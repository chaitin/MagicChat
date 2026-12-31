package cloud.baizhi.documents.tests;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ConsoleMessage;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Disposable emulator fixture; never included in the production application. */
public final class DocumentSessionRecoveryActivity extends Activity {
  private WebView web;
  private WebView authentication;
  private String fixture, requestID = "";
  private boolean finished;
  private int loads;
  private boolean live;
  private JSONObject config;
  private final String bridge = "native-document-smoke";

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    fixture = getIntent().getStringExtra("fixture");
    live = getIntent().getBooleanExtra("live", false);
    if (live) {
      new Thread(() -> {
        try {
          HttpURLConnection request = (HttpURLConnection) new URL(fixture + "/host/config").openConnection();
          try (InputStream input = request.getInputStream()) { config = new JSONObject(new String(input.readAllBytes(), StandardCharsets.UTF_8)); }
          finally { request.disconnect(); }
          runOnUiThread(this::openWebView);
        } catch (Exception error) { runOnUiThread(() -> finishResult(false, "Live configuration failed")); }
      }).start();
    } else openWebView();
  }

  private void openWebView() {
    web = new WebView(this);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    CookieManager.getInstance().setAcceptCookie(true);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    web.addJavascriptInterface(this, "ReactNativeWebView");
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onConsoleMessage(ConsoleMessage message) {
        android.util.Log.i("DocumentRecoveryTest", message.message()); return true;
      }
    });
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        android.util.Log.i("DocumentRecoveryTest", "Navigation " + request.getUrl().getPath() + " main=" + request.isForMainFrame());
        return authorize(request.getUrl().toString(), request.isForMainFrame());
      }
      @Override public void onPageFinished(WebView view, String url) {
        if (url.equals(fixture + "/studio/docs/native")) loads++;
        if (live && url.startsWith(config.optString("origin") + "/studio/")) web.evaluateJavascript(config.optString("script"), null);
      }
      @Override public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError error) {
        if (live && error.getUrl().startsWith(config.optString("origin") + "/")) handler.proceed(); else handler.cancel();
      }
      @Override public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
        android.util.Log.i("DocumentRecoveryTest", "Error " + request.getUrl().getPath() + " code=" + error.getErrorCode() + " " + error.getDescription());
      }
    });
    setContentView(web);
    web.loadUrl(live ? config.optString("documentURL") : fixture + "/studio/auth/login?next=%2Fstudio%2F");
    web.postDelayed(() -> finishResult(false, "Android WebView recovery timed out"), live ? 150000 : 40000);
  }

  private void command(String action, String callback) {
    try {
      JSONObject detail = new JSONObject().put("bridgeId", bridge).put("requestId", requestID).put("action", action);
      if (callback != null) detail.put("callbackUrl", callback);
      web.evaluateJavascript("window.dispatchEvent(new CustomEvent('magicchat-document-recovery',{detail:" + detail + "}));true;", null);
    } catch (Exception error) { finishResult(false, "Native recovery command failed"); }
  }

  @JavascriptInterface public void postMessage(String raw) {
    runOnUiThread(() -> {
      try {
        JSONObject data = new JSONObject(raw);
        if (live && data.optString("testAction").equals("prepared")) {
          String origin = config.optString("origin");
          String cookies = CookieManager.getInstance().getCookie(origin);
          if (cookies == null) { finishResult(false, "Missing provider cookie"); return; }
          for (String cookie : cookies.split(";")) {
            String name = cookie.trim().split("=", 2)[0];
            if (name.equals("__Host-magicdoc") || name.startsWith("magicdoc-lan-"))
              CookieManager.getInstance().setCookie(origin, name + "=; Path=/; Max-Age=0; Secure; HttpOnly");
          }
          CookieManager.getInstance().flush();
          web.evaluateJavascript("window.__liveExpire()", null); return;
        }
        if (live && data.has("testComplete")) { finishResult(data.getBoolean("testComplete"), data.optString("message")); return; }
        String state = data.optString("state");
        if (state.equals("ready")) {
          if (live) return;
          web.evaluateJavascript("fetch('/host/expire',{method:'POST'}).then(()=>window.dispatchEvent(new CustomEvent('magicchat-document-recovery',{detail:{bridgeId:'" + bridge + "',action:'check'}})));true;", null);
        } else if (state.equals("expired")) {
          requestID = data.getString("requestId");
          authentication = new WebView(this);
          authentication.getSettings().setJavaScriptEnabled(false);
          CookieManager.getInstance().setAcceptThirdPartyCookies(authentication, false);
          authentication.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
              return authorize(request.getUrl().toString(), false);
            }
            @Override public void onPageFinished(WebView view, String url) {
              if (url.equals((live ? config.optString("origin") : fixture) + "/studio/")) command("verify", null);
            }
            @Override public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError error) {
              if (live && error.getUrl().startsWith(config.optString("origin") + "/")) handler.proceed(); else handler.cancel();
            }
          });
          authentication.loadUrl((live ? config.optString("origin") : fixture) + "/studio/auth/login?next=%2Fstudio%2F");
        } else if (state.equals("recovered")) {
          if (authentication != null) { authentication.destroy(); authentication = null; }
          if (live) { web.evaluateJavascript("window.__liveRecovered()", null); return; }
          if (loads != 1) { finishResult(false, "Android editor was reloaded"); return; }
          web.evaluateJavascript("(window.loadMarker==='original-editor' && document.querySelector('#draft').value==='unsaved native draft')", value -> {
            if (!"true".equals(value)) { finishResult(false, "Android editor or draft changed"); return; }
            web.evaluateJavascript("fetch('/studio/save',{method:'POST',body:document.querySelector('#draft').value}).then(r=>{if(!r.ok)throw Error('save');return fetch('/studio/save')}).then(r=>r.text()).then(text=>window.ReactNativeWebView.postMessage(JSON.stringify({testSaved:text==='unsaved native draft'}))).catch(()=>window.ReactNativeWebView.postMessage(JSON.stringify({testSaved:false})));true;", null);
          });
        } else if (data.has("testSaved")) {
          finishResult(data.getBoolean("testSaved"), "Android WebView background OIDC recovered, original editor retained, draft saved and reread");
        } else if (state.equals("failed")) finishResult(false, "Android authentication iframe failed");
      } catch (Exception error) { finishResult(false, "Invalid recovery result"); }
    });
  }

  private boolean authorize(String url, boolean mainFrame) {
    if (!"/oidc/authorize".equals(android.net.Uri.parse(url).getPath())) return false;
    final boolean initial = mainFrame;
    if (!initial && (requestID.isEmpty() || mainFrame)) { finishResult(false, "Recovery did not remain in Android iframe"); return true; }
    final String transaction = initial ? "initial-" + java.util.UUID.randomUUID() : requestID;
    new Thread(() -> {
      try {
        JSONObject result = post("/host/authorize", new JSONObject().put("authorizeUrl", url).put("transaction", transaction));
        runOnUiThread(() -> (initial ? web : authentication).loadUrl(result.optString("callbackUrl")));
      } catch (Exception error) { runOnUiThread(() -> finishResult(false, "Android native SDK exchange failed")); }
    }).start();
    return true;
  }

  private JSONObject post(String path, JSONObject data) throws Exception {
    HttpURLConnection connection = (HttpURLConnection) new URL(fixture + path).openConnection();
    try {
      connection.setRequestMethod("POST");
      connection.setRequestProperty("Content-Type", "application/json");
      connection.setConnectTimeout(10000); connection.setReadTimeout(10000);
      connection.setDoOutput(true);
      connection.getOutputStream().write(data.toString().getBytes(StandardCharsets.UTF_8));
      if (connection.getResponseCode() != 200) throw new Exception("Native request failed");
      try (InputStream input = connection.getInputStream()) {
        return new JSONObject(new String(input.readAllBytes(), StandardCharsets.UTF_8));
      }
    } finally { connection.disconnect(); }
  }

  private void finishResult(boolean passed, String message) {
    if (finished) return;
    finished = true;
    new Thread(() -> {
      try { post("/host/result", new JSONObject().put("passed", passed).put("message", message)); }
      catch (Exception ignored) {}
      runOnUiThread(() -> { if (authentication != null) authentication.destroy(); web.destroy(); finish(); });
    }).start();
  }
}
