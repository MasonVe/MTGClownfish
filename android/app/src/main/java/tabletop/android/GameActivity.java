package tabletop.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/** The game's page, full screen. Its files come out of the APK; the engine it plays against runs beside it (Engine). */
public class GameActivity extends Activity {
    /** Never really contacted: requests for it are answered from the APK. "localhost" lets the page keep its art cache. */
    private static final String HOST = "localhost";
    private static final String HOME = "http://" + HOST + ":7780/";
    private static final Map<String, String> TYPES = Map.ofEntries(
            Map.entry("html", "text/html"), Map.entry("js", "text/javascript"), Map.entry("mjs", "text/javascript"),
            Map.entry("css", "text/css"), Map.entry("json", "application/json"), Map.entry("svg", "image/svg+xml"),
            Map.entry("png", "image/png"), Map.entry("jpg", "image/jpeg"), Map.entry("webp", "image/webp"),
            Map.entry("mp3", "audio/mpeg"), Map.entry("ttf", "font/ttf"), Map.entry("woff2", "font/woff2"),
            Map.entry("wasm", "application/wasm"), Map.entry("glb", "model/gltf-binary"));

    private WebView web;

    @Override
    protected void onCreate(final Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        Engine.start(getApplicationContext(), (why) -> runOnUiThread(() -> {
            if (!isFinishing()) new AlertDialog.Builder(this).setTitle("The game engine didn't start").setMessage(why).setPositiveButton("OK", null).show();
        }));
        final boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        // for scripts/android-try.mjs: the engine without the page
        if (debug && getIntent().getBooleanExtra("engineOnly", false)) return;
        WebView.setWebContentsDebuggingEnabled(debug);
        ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
            @Override public WebResourceResponse shouldInterceptRequest(final WebResourceRequest request) { return fromApk(request.getUrl()); }
        });
        open();
    }

    private void open() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        final WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // the page picks its own layout width on a phone (client/src/phone.ts)
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(final WebView v, final WebResourceRequest request) { return fromApk(request.getUrl()); }

            /** Links to anywhere else (card pages, credits) open in the browser. */
            @Override
            public boolean shouldOverrideUrlLoading(final WebView v, final WebResourceRequest request) {
                if (HOST.equals(request.getUrl().getHost())) return false;
                if ("https".equals(request.getUrl().getScheme())) startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                return true;
            }

            /** Android took the page's memory back: draw it again. The engine still has the game. */
            @Override
            public boolean onRenderProcessGone(final WebView v, final RenderProcessGoneDetail detail) {
                v.destroy();
                open();
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(HOME);
    }

    /** A file of the page's, or null for any other site (fetched as usual). */
    private WebResourceResponse fromApk(final Uri url) {
        if (!HOST.equals(url.getHost())) return null;
        final String asked = url.getPath();
        final String path = asked == null || asked.isEmpty() || asked.equals("/") ? "index.html" : asked.substring(1);
        final String type = TYPES.getOrDefault(path.substring(path.lastIndexOf('.') + 1), "application/octet-stream");
        final Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        try {
            return new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, 200, "OK", headers, getAssets().open("www/" + path));
        } catch (final IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
        }
    }

    @Override
    public void onWindowFocusChanged(final boolean focused) {
        super.onWindowFocusChanged(focused);
        final WindowInsetsController bars = getWindow().getInsetsController();
        if (!focused || bars == null) return;
        bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsets.Type.systemBars());
    }

    @Override protected void onPause() { super.onPause(); if (web != null) web.onPause(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }

    /** Back leaves the app as Home does, so a stray swipe never ends a game. */
    @Override public void onBackPressed() { moveTaskToBack(true); }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
