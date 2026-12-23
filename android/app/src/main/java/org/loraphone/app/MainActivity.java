package org.loraphone.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private WebView web;
    private UsbBridge radio;
    private boolean resumed;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout frame = new FrameLayout(this);
        web = new WebView(this);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        frame.addView(web);
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        radio = new UsbBridge(web);
        web.setWebViewClient(new OfflineClient());
        web.addJavascriptInterface(radio, "LoRaDroid");
        web.loadUrl(LocalSite.HOME);
    }

    private final class OfflineClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !request.isForMainFrame() || !"GET".equals(request.getMethod())
                    || !"index.html".equals(LocalSite.asset(request.getUrl().toString()));
        }

        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
            radio.navigating();
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            String name = LocalSite.asset(request.getUrl().toString());
            if (name != null && "GET".equals(request.getMethod())
                    && (!request.isForMainFrame() || name.equals("index.html"))) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", LocalSite.CSP);
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Cache-Control", "no-store");
                try {
                    return new WebResourceResponse(LocalSite.mime(name), "UTF-8", 200, "OK", headers,
                            getAssets().open(name));
                } catch (IOException ignored) {
                    // Never fall back to fetching a missing asset online.
                }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null,
                    new ByteArrayInputStream(new byte[0]));
        }
    }

    @Override protected void onResume() {
        super.onResume();
        if (resumed) {
            web.evaluateJavascript("window.dispatchEvent(new Event('loraphone-resume'));", null);
        }
        resumed = true;
    }

    @Override protected void onStop() {
        web.evaluateJavascript("window.dispatchEvent(new Event('loraphone-suspend'));", null);
        super.onStop();
    }

    @Override protected void onDestroy() {
        radio.shutdown();
        web.removeJavascriptInterface("LoRaDroid");
        if (web.getParent() instanceof ViewGroup parent) parent.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
