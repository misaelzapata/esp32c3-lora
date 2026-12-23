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
import java.io.IOException;
import java.util.function.Consumer;

/** One native Espressif CDC-ACM port. All methods run on the same USB worker. */
final class CdcPort implements AutoCloseable {
    private final UsbDevice device;
    private final UsbDeviceConnection connection;
    private final UsbInterface control;
    private final UsbInterface data;
    private final UsbEndpoint in;
    private final UsbEndpoint out;
    private final byte[] buffer;
    private final RadioProtocol.Lines lines = new RadioProtocol.Lines();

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
                || !manager.hasPermission(device)) throw new IOException("Acceso USB denegado.");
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
            throw new IOException("No se encontró la interfaz CDC de la C3.");
        UsbEndpoint in = null;
        UsbEndpoint out = null;
        for (int i = 0; i < data.getEndpointCount(); i++) {
            UsbEndpoint endpoint = data.getEndpoint(i);
            if (endpoint.getType() != USB_ENDPOINT_XFER_BULK) continue;
            if (endpoint.getDirection() == USB_DIR_IN) in = endpoint;
            if (endpoint.getDirection() == USB_DIR_OUT) out = endpoint;
        }
        if (in == null || out == null) throw new IOException("Faltan los canales de datos de la C3.");
        UsbDeviceConnection connection = manager.openDevice(device);
        if (connection == null) throw new IOException("No se pudo abrir la placa.");
        try {
            if (!connection.claimInterface(control, true) || !connection.claimInterface(data, true)) {
                throw new IOException("El puerto USB está ocupado.");
            }
            // Match the WebUSB client. 2,000,000 baud 8N1, assert DTR once, no RTS reset sequence.
            byte[] coding = { (byte) 0x80, (byte) 0x84, 0x1e, 0, 0, 0, 8 };
            int written = connection.controlTransfer(0x21, 0x20, 0, control.getId(), coding, coding.length, 400);
            if (written != coding.length) throw new IOException("La placa rechazó la configuración CDC.");
            connection.controlTransfer(0x21, 0x22, 1, control.getId(), null, 0, 400);
            return new CdcPort(device, connection, control, data, in, out);
        } catch (IOException | RuntimeException e) {
            connection.close();
            throw e;
        }
    }

    boolean present(UsbManager manager) {
        UsbDevice current = manager.getDeviceList().get(device.getDeviceName());
        return current != null && current.getDeviceId() == device.getDeviceId()
                && RadioProtocol.accepts(current.getVendorId(), current.getProductId())
                && manager.hasPermission(current);
    }

    boolean read(Consumer<String> reply) {
        int read = connection.bulkTransfer(in, buffer, buffer.length, 30);
        if (read > 0) lines.push(buffer, read, reply);
        // A short timeout without data returns a negative count, just like a detach.
        return read > 0;
    }

    void write(byte[] bytes) throws IOException {
        for (int at = 0; at < bytes.length;) {
            int n = connection.bulkTransfer(out, bytes, at, bytes.length - at, 350);
            if (n <= 0) throw new IOException("Se interrumpió la escritura USB.");
            at += n;
        }
    }

    @Override public void close() {
        try {
            connection.releaseInterface(data);
            connection.releaseInterface(control);
        } finally {
            connection.close();
        }
    }
}
