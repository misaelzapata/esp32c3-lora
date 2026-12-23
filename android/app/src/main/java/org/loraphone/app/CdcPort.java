package org.loraphone.app;

import static android.hardware.usb.UsbConstants.USB_CLASS_CDC_DATA;
import static android.hardware.usb.UsbConstants.USB_CLASS_COMM;
import static android.hardware.usb.UsbConstants.USB_DIR_IN;
import static android.hardware.usb.UsbConstants.USB_DIR_OUT;
import static android.hardware.usb.UsbConstants.USB_ENDPOINT_XFER_BULK;

import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.SystemClock;
import java.io.IOException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** One native Espressif CDC-ACM port. All methods run on the same USB worker. */
final class CdcPort implements AutoCloseable {
    static final int READ_TIMEOUT_MS = 30;
    static final int WRITE_TIMEOUT_MS = 350;

    /** The outcome of one transfer once a negative count has been explained.
     * LOST: the device stopped answering. FAULT: it answers, yet every transfer fails. */
    enum Transfer { DATA, IDLE, LOST, FAULT }

    /** A transfer that ends with -1 means a timeout or a dead device, so tell them apart.
     * A timeout uses up the whole wait. Anything that fails sooner is checked with a probe. */
    static final class Health {
        static final int EARLY_MARGIN_MS = 5;
        static final int MAX_EARLY_FAILURES = 25;
        private int earlyFailures;

        Transfer after(int count, long elapsedMs, int timeoutMs, BooleanSupplier probe) {
            if (count > 0) {
                earlyFailures = 0;
                return Transfer.DATA;
            }
            if (count == 0 || elapsedMs >= timeoutMs - EARLY_MARGIN_MS) {
                // A zero-length packet, or a full wait with nothing to read.
                earlyFailures = 0;
                return Transfer.IDLE;
            }
            if (!probe.getAsBoolean()) return Transfer.LOST;
            return ++earlyFailures >= MAX_EARLY_FAILURES ? Transfer.FAULT : Transfer.IDLE;
        }
    }

    private final UsbDevice device;
    private final UsbDeviceConnection connection;
    private final UsbInterface control;
    private final UsbInterface data;
    private final UsbEndpoint in;
    private final UsbEndpoint out;
    private final byte[] buffer;
    private final RadioProtocol.Lines lines = new RadioProtocol.Lines();
    private final Health health = new Health();
    private final byte[] status = new byte[2];
    private boolean closed;

    private CdcPort(UsbDevice device, UsbDeviceConnection connection, UsbInterface control,
                    UsbInterface data, UsbEndpoint in, UsbEndpoint out) {
        this.device = device;
        this.connection = connection;
        this.control = control;
        this.data = data;
        this.in = in;
        this.buffer = new byte[in.getMaxPacketSize()];
        this.out = out;
    }

    static CdcPort open(UsbManager manager, UsbDevice device) throws IOException {
        if (!RadioProtocol.accepts(device.getVendorId(), device.getProductId())
                || !manager.hasPermission(device)) throw new IOException("access denied");
        UsbInterface control = null;
        UsbInterface data = null;
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface item = device.getInterface(i);
            if (item.getAlternateSetting() != 0) continue;
            if (item.getInterfaceClass() == USB_CLASS_COMM && item.getInterfaceSubclass() == 2) {
                control = item;
            } else if (item.getInterfaceClass() == USB_CLASS_CDC_DATA) {
                data = item;
            }
        }
        if (control == null || data == null || data.getId() != control.getId() + 1)
            throw new IOException("no CDC interface");
        UsbEndpoint in = null;
        UsbEndpoint out = null;
        for (int i = 0; i < data.getEndpointCount(); i++) {
            UsbEndpoint endpoint = data.getEndpoint(i);
            if (endpoint.getType() != USB_ENDPOINT_XFER_BULK) continue;
            if (endpoint.getDirection() == USB_DIR_IN) in = endpoint;
            if (endpoint.getDirection() == USB_DIR_OUT) out = endpoint;
        }
        if (in == null || out == null) throw new IOException("no bulk endpoints");
        UsbDeviceConnection connection = manager.openDevice(device);
        if (connection == null) throw new IOException("open failed");
        try {
            if (!connection.claimInterface(control, true) || !connection.claimInterface(data, true)) {
                throw new IOException("interface busy");
            }
            // Match the WebUSB client. 2,000,000 baud 8N1, assert DTR once, no RTS reset sequence.
            byte[] coding = { (byte) 0x80, (byte) 0x84, 0x1e, 0, 0, 0, 8 };
            int written = connection.controlTransfer(0x21, 0x20, 0, control.getId(), coding, coding.length, 400);
            if (written != coding.length) throw new IOException("line coding rejected");
            connection.controlTransfer(0x21, 0x22, 1, control.getId(), null, 0, 400);
            return new CdcPort(device, connection, control, data, in, out);
        } catch (IOException | RuntimeException e) {
            connection.close();
            throw e;
        }
    }

    /** Null while the port is usable, otherwise why it is not. Never throws. */
    RadioProtocol.Failure check(UsbManager manager) {
        try {
            UsbDevice current = manager.getDeviceList().get(device.getDeviceName());
            if (current == null || !same(current)) return RadioProtocol.Failure.DETACHED;
            return manager.hasPermission(current) ? null : RadioProtocol.Failure.PERMISSION_REVOKED;
        } catch (RuntimeException e) {
            return RadioProtocol.Failure.IO_ERROR;
        }
    }

    boolean same(UsbDevice other) {
        return other != null && device.getDeviceName().equals(other.getDeviceName())
                && other.getDeviceId() == device.getDeviceId()
                && RadioProtocol.accepts(other.getVendorId(), other.getProductId());
    }

    Transfer read(Consumer<String> reply) {
        if (closed) return Transfer.LOST;
        long start = SystemClock.elapsedRealtime();
        int read = connection.bulkTransfer(in, buffer, buffer.length, READ_TIMEOUT_MS);
        Transfer result = health.after(read, SystemClock.elapsedRealtime() - start, READ_TIMEOUT_MS, this::responds);
        if (result == Transfer.DATA) lines.push(buffer, read, reply);
        return result;
    }

    /** Throws WriteTimeout when nothing was sent and the device still answers, so the port stays open.
     * Any other failure means the port is unusable: a partial line would corrupt the next one. */
    void write(byte[] bytes) throws IOException {
        if (closed) throw new IOException("closed");
        for (int at = 0; at < bytes.length;) {
            int n = connection.bulkTransfer(out, bytes, at, bytes.length - at, WRITE_TIMEOUT_MS);
            if (n <= 0) {
                if (at == 0 && responds()) throw new WriteTimeout();
                throw new IOException("write failed");
            }
            at += n;
        }
    }

    static final class WriteTimeout extends IOException {
        WriteTimeout() {
            super("write timeout");
        }
    }

    /** Standard GET_STATUS to the device. A detached device fails at once. */
    private boolean responds() {
        if (closed) return false;
        try {
            return connection.controlTransfer(0x80, 0x00, 0, 0, status, status.length, 100) == status.length;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** Idempotent. Each step runs even if an earlier one fails, since an unplug invalidates the handle. */
    @Override public void close() {
        if (closed) return;
        closed = true;
        try {
            connection.releaseInterface(data);
        } catch (RuntimeException ignored) {
            // The interface is gone with the device.
        }
        try {
            connection.releaseInterface(control);
        } catch (RuntimeException ignored) {
            // Same as above.
        }
        try {
            connection.close();
        } catch (RuntimeException ignored) {
            // Nothing is left to release.
        }
    }
}
