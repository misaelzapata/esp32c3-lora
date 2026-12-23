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

/** Serialized CDC port and permission state. The WebView never gets raw USB access. */
final class UsbBridge {
    private static final String INVALID = "Solicitud de radio inválida.";
    private final Context context;
    private final WebView web;
    private final UsbManager manager;
    private final HandlerThread thread = new HandlerThread("LoRaPhone USB");
    private final Handler io;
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
    private final Runnable readNext = this::read;
    private final Runnable expire = () -> cancelPending("Venció la espera del permiso USB.");

    UsbBridge(WebView view) {
        web = view;
        context = view.getContext().getApplicationContext();
        manager = context.getSystemService(UsbManager.class);
        thread.start();
        io = new Handler(thread.getLooper());
        IntentFilter filter = new IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED);
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            context.registerReceiver(receiver, filter);
        }
    }

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context ignored, Intent intent) {
            if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(intent.getAction())) {
                io.post(() -> {
                    try {
                        if (pending != null && !attached(expected)) cancelPending("Se desconectó la C3.");
                        if (port != null && !port.present(manager)) disconnect(true);
                    } catch (RuntimeException e) {
                        cancelPending("Se perdió el acceso USB.");
                        disconnect(true);
                    }
                });
            }
        }
    };

    private void emit(int origin, String json) {
        web.post(() -> {
            if (!stopped && page == origin) {
                web.evaluateJavascript("if (typeof window.loraNativeEvent === 'function') "
                        + "window.loraNativeEvent(" + json + ");", null);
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

        void reply(String error) {
            if (complete) return;
            complete = true;
            String status = error == null ? "true" : "false,\"error\":" + JSONObject.quote(error);
            emit(origin, "{\"id\":" + id + ",\"ok\":" + status + "}");
        }
    }

    @JavascriptInterface public void postMessage(String json) {
        if (stopped || json == null || json.length() > 512) return;
        int origin = page;
        io.post(() -> {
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
                    if (pending == request) cancelPending("No se pudo solicitar acceso USB.");
                    request.reply("No se pudo completar la operación USB.");
                }
            } catch (JSONException ignored) {
                // A malformed envelope has no reliable request ID to answer.
            }
        });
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
            if (bytes == null) request.reply(INVALID);
            else if (port == null) request.reply("Conectá la C3 primero.");
            else {
                try {
                    port.write(bytes);
                    request.reply(null);
                } catch (IOException | RuntimeException e) {
                    request.reply("Se interrumpió la escritura USB.");
                    disconnect(true);
                }
            }
        } else {
            request.reply(INVALID);
        }
    }

    private void open(Request request, String op) {
        if (port != null || pending != null) {
            request.reply("Ya hay una conexión USB en curso.");
            return;
        }
        UsbDevice selected = null;
        for (UsbDevice candidate : manager.getDeviceList().values()) {
            if (!RadioProtocol.accepts(candidate.getVendorId(), candidate.getProductId())) continue;
            if (selected != null) {
                request.reply("Conectá una sola C3 a este teléfono.");
                return;
            }
            selected = candidate;
        }
        if (selected == null) {
            request.reply("No se encontró una C3 en el puerto USB.");
            return;
        }
        switch (RadioProtocol.access(op, manager.hasPermission(selected))) {
            case CONNECT -> { connect(request, selected); return; }
            case DENY -> { request.reply("Conectá la C3 para autorizar el acceso USB."); return; }
            case ASK -> { /* Only a manual open can reach the permission prompt. */ }
        }
        // An immutable intent identifies the request. Recheck access with UsbManager itself.
        int ticket = ++nextTicket;
        Intent intent = UsbGrantReceiver.callback(context, io, () -> handlePermission(ticket));
        permission = PendingIntent.getBroadcast(context, ticket, intent,
                PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE);
        pending = request;
        expected = selected;
        manager.requestPermission(selected, permission);
        io.postDelayed(expire, 45_000);
    }

    private boolean attached(UsbDevice device) {
        UsbDevice now = manager.getDeviceList().get(device.getDeviceName());
        return now != null && now.getDeviceId() == device.getDeviceId()
                && RadioProtocol.accepts(now.getVendorId(), now.getProductId());
    }

    private void handlePermission(int ticket) {
        if (pending == null || ticket != nextTicket) return;
        Request request = pending;
        UsbDevice device = expected;
        clearPending();
        try {
            if (!attached(device) || !manager.hasPermission(device)) {
                request.reply("No se concedió acceso a la C3.");
            } else {
                connect(request, device);
            }
        } catch (RuntimeException e) {
            request.reply("No se pudo validar el acceso a la C3.");
        }
    }

    private void clearPending() {
        io.removeCallbacks(expire);
        pending = null;
        expected = null;
        if (permission != null) permission.cancel();
        permission = null;
    }

    private void cancelPending(String reason) {
        if (pending != null) pending.reply(reason);
        clearPending();
    }

    private void connect(Request request, UsbDevice selected) {
        try {
            port = CdcPort.open(manager, selected);
            activePage = request.origin;
            request.reply(null);
            io.post(readNext);
        } catch (IOException | RuntimeException e) {
            request.reply("No se pudo abrir el puerto serie de la C3.");
        }
    }

    private void read() {
        if (port == null || stopped || activePage != page) return;
        try {
            long now = SystemClock.elapsedRealtime();
            if (now - lastCheck >= 500) {
                lastCheck = now;
                if (!port.present(manager)) {
                    disconnect(true);
                    return;
                }
            }
            boolean gotData = port.read(line -> emit(activePage, "{\"line\":" + JSONObject.quote(line) + "}"));
            io.postDelayed(readNext, gotData ? 0 : 10);
        } catch (RuntimeException e) {
            disconnect(true);
        }
    }

    private void disconnect(boolean notify) {
        io.removeCallbacks(readNext);
        if (port == null) return;
        CdcPort old = port;
        port = null;
        try {
            old.close();
        } catch (RuntimeException ignored) {
            // A physical unplug can invalidate the handle before releaseInterface runs.
        }
        if (notify) emit(activePage, "{\"disconnected\":true}");
    }

    private void reset() {
        cancelPending("Conexión cancelada.");
        disconnect(false);
    }

    void navigating() {
        page++;
        io.post(this::reset);
    }

    void shutdown() {
        stopped = true;
        context.unregisterReceiver(receiver);
        io.post(() -> {
            reset();
            thread.quitSafely();
        });
    }
}
