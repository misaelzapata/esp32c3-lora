package org.loraphone.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.usb.UsbManager;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.facebook.react.bridge.BaseActivityEventListener;
import com.facebook.react.bridge.LifecycleEventListener;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Map;
import java.util.HashMap;
import org.json.JSONObject;

/**
 * React Native owns chat, navigation, camera and input. The existing offline HTTPS
 * origin remains a private protocol runtime so an older non-exportable room key
 * and encrypted history stay usable in place during the APK update.
 */
public final class LoRaEngine extends ReactContextBaseJavaModule implements LifecycleEventListener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView core;
    private UsbBridge radio;
    private boolean started;
    private boolean closed;
    private int failures;
    private final BaseActivityEventListener usbEvents = new BaseActivityEventListener() {
        @Override public void onNewIntent(Intent intent) {
            if (!UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(intent.getAction())) return;
            // Treat the intent only as a wake-up. Native USB discovery checks
            // the grant, VID/PID and CDC interfaces again before opening.
            main.post(() -> dispatch("attached", ""));
        }
    };

    LoRaEngine(ReactApplicationContext context) {
        super(context);
        context.addLifecycleEventListener(this);
        context.addActivityEventListener(usbEvents);
    }

    @Override public String getName() { return "LoRaEngine"; }
    @ReactMethod public void addListener(String eventName) {}
    @ReactMethod public void removeListeners(double count) {}

    @ReactMethod public void start() {
        main.post(() -> {
            if (closed) return;
            started = true;
            failures = 0;
            if (core == null) attach();
            else dispatch("status", "");
        });
    }

    @ReactMethod public void post(String action, String value) {
        if (action == null || action.length() > 32 || value == null || value.length() > 8192) return;
        main.post(() -> dispatch(action,value));
    }

    // Invoked explicitly from the recovery screen if the protocol page fails
    // to start. Sending a status request to a missing worker would do nothing.
    @ReactMethod public void restart() {
        main.post(() -> {
            if (closed) return;
            started = true;
            failures = 0;
            dispose();
            attach();
        });
    }

    private void dispatch(String action, String value) {
        if (core == null || closed) return;
        core.evaluateJavascript("window.command?.(" + JSONObject.quote(action)
                + "," + JSONObject.quote(value) + ")",null);
    }

    private void emit(String state) {
        ReactApplicationContext context = getReactApplicationContext();
        if (closed || !context.hasActiveReactInstance()) return;
        context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                .emit("LoRaState", state);
    }

    private final class Output {
        private final WebView sender;
        Output(WebView sender) { this.sender = sender; }
        @JavascriptInterface public void state(String value) {
            if (value == null || value.length() > 500000) return;
            main.post(() -> { if (core == sender) emit(value); });
        }
        @JavascriptInterface public void devices() {
            main.post(() -> {
                Activity host = getReactApplicationContext().getCurrentActivity();
                if (core == sender && host != null && !host.isFinishing() && !host.isDestroyed())
                    host.startActivity(new Intent(host, DevicesActivity.class));
            });
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void attach() {
        Activity host = getReactApplicationContext().getCurrentActivity();
        if (host == null || host.isFinishing() || host.isDestroyed() || core != null || closed) return;
        WebView engine = core = new WebView(host);
        engine.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        engine.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        engine.setFocusable(false);
        engine.setClickable(false);
        engine.setAlpha(0f);
        WebSettings s = engine.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        radio = new UsbBridge(engine);
        engine.addJavascriptInterface(radio, "LoRaDroid");
        engine.addJavascriptInterface(new Output(engine), "LoRaUI");
        engine.setWebViewClient(new OfflineProtocol());
        // Do not put a transparent hit target over React's input surface.
        ViewGroup parent = host.findViewById(android.R.id.content);
        parent.addView(engine,0,new ViewGroup.LayoutParams(1,1));
        engine.loadUrl(LocalSite.HOME);
    }

    private final class OfflineProtocol extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return true;
        }

        @Override public void onPageStarted(WebView view,String url,Bitmap icon) {
            if (core == view && radio != null) radio.navigating();
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            boolean home = request.isForMainFrame() && LocalSite.HOME.equals(url);
            String asset = home ? "engine.html" : LocalSite.asset(url);
            if ((home || (!request.isForMainFrame() && asset != null && asset.endsWith(".js")))
                    && "GET".equals(request.getMethod())) {
                try {
                    Map<String,String> headers = new HashMap<>();
                    headers.put("Content-Security-Policy", LocalSite.CSP);
                    headers.put("X-Content-Type-Options","nosniff");
                    headers.put("Cache-Control","no-store");
                    return new WebResourceResponse(home ? "text/html" : "text/javascript", "UTF-8",
                            200,"OK", headers,
                            getReactApplicationContext().getAssets().open(asset));
                } catch (IOException ignored) {}
            }
            return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,
                    new ByteArrayInputStream(new byte[0]));
        }

        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (core == view) {
                dispose();
                if (++failures <= 2) main.postDelayed(LoRaEngine.this::attach,650);
                else emit("{\"ready\":true,\"error\":\"Se interrumpió la sesión local. Volvé a abrir LoRaPhone.\"}");
            }
            return true;
        }
    }

    private void dispose() {
        WebView old = core;
        core = null;
        if (radio != null) { radio.shutdown(); radio = null; }
        if (old != null) {
            if (old.getParent() instanceof ViewGroup parent) parent.removeView(old);
            old.destroy();
        }
    }

    @Override public void onHostPause() { dispatch("suspend",""); }
    @Override public void onHostResume() {
        if (started && core == null) attach();
        dispatch("resume","");
    }
    @Override public void onHostDestroy() { dispose(); }

    @Override public void invalidate() {
        getReactApplicationContext().removeLifecycleEventListener(this);
        getReactApplicationContext().removeActivityEventListener(usbEvents);
        main.post(() -> { closed = true; dispose(); });
        super.invalidate();
    }
}
