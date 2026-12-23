package org.loraphone.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.IOException;
import org.json.JSONException;
import org.json.JSONObject;
import org.loraphone.app.RadioProtocol.Failure;

/** Serialized CDC port and permission state. The WebView never gets raw USB access.
 * Every task on the USB worker is guarded: an exception escaping a HandlerThread ends the process. */
final class UsbBridge {
    private static final int CHECK_INTERVAL_MS = 500;
    private static final int PERMISSION_WAIT_MS = 45_000;
    private final Context context;
    private final WebView web;
    private final UsbManager manager;
    private final HandlerThread thread = new HandlerThread("LoRaPhone USB");
    private final Handler io;
    private final boolean listening;
    private volatile int page;
    private volatile boolean stopped;

    // Only the USB worker uses the fields below.
    private CdcPort port;
    private long lastCheck;
    private int nextTicket;
    private int activePage;
    private Request pending;
    private UsbDevice expected;
    private PendingIntent permission;
    private final Runnable readNext = guarded(this::read);
    private final Runnable expire = guarded(() -> cancelPending(Failure.PERMISSION_TIMEOUT));

    UsbBridge(WebView view) {
        web = view;
        context = view.getContext().getApplicationContext();
        manager = context.getSystemService(UsbManager.class);
        thread.start();
        io = new Handler(thread.getLooper());
        listening = listen();
    }

    private boolean listen() {
        IntentFilter filter = new IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                context.registerReceiver(receiver, filter);
            }
            return true;
        } catch (RuntimeException e) {
            // The periodic presence check still finds an unplug without the broadcast.
            return false;
        }
    }

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context ignored, Intent intent) {
            if (!UsbManager.ACTION_USB_DEVICE_DETACHED.equals(intent.getAction())) return;
            UsbDevice gone = detachedDevice(intent);
            io.post(guarded(() -> detached(gone)));
        }
    };

    @SuppressWarnings("deprecation")
    private static UsbDevice detachedDevice(Intent intent) {
        try {
            return Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
                    : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void detached(UsbDevice gone) {
        if (pending != null && (sameDevice(expected, gone) || !attached(expected))) {
            cancelPending(Failure.DETACHED);
        }
        if (port == null) return;
        if (gone != null && port.same(gone)) {
            disconnect(Failure.DETACHED);
        } else {
            Failure lost = port.check(manager);
            if (lost != null) disconnect(lost);
        }
    }

    /** Runs a worker task so that no exception leaves it. On failure, release everything and tell the page. */
    private Runnable guarded(Runnable task) {
        return () -> {
            try {
                task.run();
            } catch (RuntimeException e) {
                recover();
            }
        };
    }

    private void recover() {
        try {
            cancelPending(Failure.INTERNAL);
        } catch (RuntimeException ignored) {
            // Keep releasing the port below.
        }
        try {
            disconnect(Failure.IO_ERROR);
        } catch (RuntimeException ignored) {
            // The port reference is already cleared.
        }
    }

    private void emit(int origin, String json) {
        web.post(() -> {
            if (stopped || page != origin) return;
            try {
                web.evaluateJavascript("if (typeof window.loraNativeEvent === 'function') "
                        + "window.loraNativeEvent(" + json + ");", null);
            } catch (RuntimeException ignored) {
                // The WebView is being torn down; the page is gone with it.
            }
        });
    }

    private final class Request {
        final long id;
        final int origin;
        boolean complete;

        Request(long id, int origin) {
            this.id = id;
            this.origin = origin;
        }

        void reply(Failure failure) {
            if (complete) return;
            complete = true;
            emit(origin, RadioProtocol.reply(id, failure));
        }
    }

    @JavascriptInterface public void postMessage(String json) {
        if (stopped || json == null || json.length() > 512) return;
        int origin = page;
        io.post(guarded(() -> {
            if (stopped || origin != page) return;
            try {
                JSONObject message = new JSONObject(json);
                Object id = message.opt("id");
                if (!(id instanceof Integer || id instanceof Long)) return;
                long n = ((Number) id).longValue();
                if (n < 0 || n > RadioProtocol.MAX_JS_ID) return;
                Request request = new Request(n, origin);
                try {
                    execute(request, message);
                } catch (RuntimeException e) {
                    if (pending == request) cancelPending(Failure.INTERNAL);
                    request.reply(Failure.INTERNAL);
                }
            } catch (JSONException ignored) {
                // A malformed envelope has no reliable request ID to answer.
            }
        }));
    }

    private void execute(Request request, JSONObject message) {
        String op = message.optString("op");
        if (("open".equals(op) || "resume".equals(op)) && message.length() == 2) {
            open(request, op);
        } else if ("close".equals(op) && message.length() == 2) {
            reset();
            request.reply(null);
        } else if ("write".equals(op) && message.length() == 3 && message.opt("line") instanceof String) {
            byte[] bytes = RadioProtocol.encode(message.optString("line"));
            if (bytes == null) request.reply(Failure.INVALID_REQUEST);
            else if (port == null) request.reply(Failure.NOT_CONNECTED);
            else write(request, bytes);
        } else {
            request.reply(Failure.INVALID_REQUEST);
        }
    }

    private void write(Request request, byte[] bytes) {
        try {
            port.write(bytes);
            request.reply(null);
        } catch (CdcPort.WriteTimeout e) {
            // Nothing was sent and the C3 still answers: keep the port, let the page retry.
            request.reply(Failure.WRITE_TIMEOUT);
        } catch (IOException | RuntimeException e) {
            Failure lost = port.check(manager);
            Failure reason = lost != null ? lost : Failure.IO_ERROR;
            request.reply(reason);
            disconnect(reason);
        }
    }

    private void open(Request request, String op) {
        if (port != null || pending != null) {
            request.reply(Failure.BUSY);
            return;
        }
        UsbDevice selected = null;
        for (UsbDevice candidate : manager.getDeviceList().values()) {
            if (!RadioProtocol.accepts(candidate.getVendorId(), candidate.getProductId())) continue;
            if (selected != null) {
                request.reply(Failure.MULTIPLE_DEVICES);
                return;
            }
            selected = candidate;
        }
        if (selected == null) {
            request.reply(Failure.NO_DEVICE);
            return;
        }
        switch (RadioProtocol.access(op, manager.hasPermission(selected))) {
            case CONNECT -> { connect(request, selected); return; }
            case DENY -> { request.reply(Failure.PERMISSION_REQUIRED); return; }
            case ASK -> { /* Only a manual open can reach the permission prompt. */ }
        }
        // An immutable intent identifies the request. Recheck access with UsbManager itself.
        int ticket = ++nextTicket;
        Intent intent = UsbGrantReceiver.callback(context, io, guarded(() -> handlePermission(ticket)));
        permission = PendingIntent.getBroadcast(context, ticket, intent,
                PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE);
        pending = request;
        expected = selected;
        manager.requestPermission(selected, permission);
        io.postDelayed(expire, PERMISSION_WAIT_MS);
    }

    private static boolean sameDevice(UsbDevice a, UsbDevice b) {
        return a != null && b != null && a.getDeviceName().equals(b.getDeviceName())
                && a.getDeviceId() == b.getDeviceId();
    }

    private boolean attached(UsbDevice device) {
        if (device == null) return false;
        UsbDevice now = manager.getDeviceList().get(device.getDeviceName());
        return sameDevice(device, now) && RadioProtocol.accepts(now.getVendorId(), now.getProductId());
    }

    private void handlePermission(int ticket) {
        if (pending == null || ticket != nextTicket) return;
        Request request = pending;
        UsbDevice device = expected;
        clearPending();
        try {
            if (!attached(device)) request.reply(Failure.DETACHED);
            else if (!manager.hasPermission(device)) request.reply(Failure.PERMISSION_DENIED);
            else connect(request, device);
        } catch (RuntimeException e) {
            request.reply(Failure.PERMISSION_DENIED);
        }
    }

    private void clearPending() {
        io.removeCallbacks(expire);
        pending = null;
        expected = null;
        PendingIntent old = permission;
        permission = null;
        if (old != null) old.cancel();
    }

    private void cancelPending(Failure reason) {
        Request request = pending;
        clearPending();
        if (request != null) request.reply(reason);
    }

    private void connect(Request request, UsbDevice selected) {
        try {
            port = CdcPort.open(manager, selected);
            activePage = request.origin;
            lastCheck = SystemClock.elapsedRealtime();
            request.reply(null);
            io.post(readNext);
        } catch (IOException | RuntimeException e) {
            request.reply(attached(selected) ? Failure.OPEN_FAILED : Failure.DETACHED);
        }
    }

    private void read() {
        if (port == null || stopped || activePage != page) return;
        long now = SystemClock.elapsedRealtime();
        if (now - lastCheck >= CHECK_INTERVAL_MS) {
            lastCheck = now;
            Failure lost = port.check(manager);
            if (lost != null) {
                disconnect(lost);
                return;
            }
        }
        int origin = activePage;
        CdcPort.Transfer result = port.read(line -> emit(origin, "{\"line\":" + RadioProtocol.quote(line) + "}"));
        switch (result) {
            case DATA -> io.post(readNext);
            case IDLE -> io.postDelayed(readNext, 10);
            case LOST -> {
                // The device stopped answering. The list may still hold it for a moment after an unplug.
                Failure lost = port.check(manager);
                disconnect(lost == Failure.PERMISSION_REVOKED ? lost : Failure.DETACHED);
            }
            case FAULT -> disconnect(Failure.IO_ERROR);
        }
    }

    /** Stops reading and releases the port. A null reason closes quietly, as on a page request. */
    private void disconnect(Failure reason) {
        io.removeCallbacks(readNext);
        if (port == null) return;
        CdcPort old = port;
        port = null;
        old.close();
        if (reason != null) emit(activePage, RadioProtocol.disconnected(reason));
    }

    private void reset() {
        cancelPending(Failure.CANCELLED);
        disconnect(null);
    }

    void navigating() {
        page++;
        io.post(guarded(this::reset));
    }

    /** Idempotent. Call it on the main thread before the WebView is destroyed. */
    void shutdown() {
        if (stopped) return;
        stopped = true;
        if (listening) {
            try {
                context.unregisterReceiver(receiver);
            } catch (IllegalArgumentException ignored) {
                // Already unregistered.
            }
        }
        boolean queued = io.post(() -> {
            try {
                reset();
            } catch (RuntimeException ignored) {
                // Quit regardless, so the thread never outlives the bridge.
            } finally {
                thread.quitSafely();
            }
        });
        if (!queued) thread.quitSafely();
    }
}
