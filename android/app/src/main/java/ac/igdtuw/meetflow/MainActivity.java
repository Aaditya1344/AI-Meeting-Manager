package ac.igdtuw.meetflow;

import android.app.Dialog;
import android.app.DownloadManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.annotation.NonNull;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String GOOGLE_WEB_CLIENT_ID =
        "382650062693-tfmb5ccmpmiakoh4g98cspapmamq8oik.apps.googleusercontent.com";

    private CredentialManager credentialManager;
    private final ExecutorService authExecutor = Executors.newSingleThreadExecutor();
    private Dialog authPopupDialog;

    private static final String WEBVIEW_ENHANCEMENTS_JS =
        "(function(){" +
        "  if (!window.__meetflowBlobHooked) {" +
        "    window.__meetflowBlobHooked = true;" +
        "    var blobMap = new Map();" +
        "    var origCreate = URL.createObjectURL;" +
        "    URL.createObjectURL = function(obj) {" +
        "      var u = origCreate.call(URL, obj);" +
        "      if (obj instanceof Blob) blobMap.set(u, obj);" +
        "      return u;" +
        "    };" +
        "    var origRevoke = URL.revokeObjectURL;" +
        "    URL.revokeObjectURL = function(u) {" +
        "      setTimeout(function(){ blobMap.delete(u); origRevoke.call(URL, u); }, 5000);" +
        "    };" +
        "    var origClick = HTMLAnchorElement.prototype.click;" +
        "    HTMLAnchorElement.prototype.click = function() {" +
        "      var href = this.getAttribute('href') || this.href || '';" +
        "      var dl = this.getAttribute('download') || '';" +
        "      if (window.AndroidBlobDownloader && (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0)) {" +
        "        if (href.indexOf('data:') === 0) {" +
        "          window.AndroidBlobDownloader.saveBase64File(href, dl || 'download.doc', '');" +
        "          return;" +
        "        }" +
        "        var cachedBlob = blobMap.get(href);" +
        "        var sendBlob = function(b) {" +
        "          var reader = new FileReader();" +
        "          reader.onloadend = function() {" +
        "            window.AndroidBlobDownloader.saveBase64File(reader.result, dl || 'download.doc', b.type || '');" +
        "          };" +
        "          reader.readAsDataURL(b);" +
        "        };" +
        "        if (cachedBlob) { sendBlob(cachedBlob); return; }" +
        "        fetch(href).then(function(r){ return r.blob(); }).then(sendBlob).catch(function(){});" +
        "        return;" +
        "      }" +
        "      return origClick.apply(this, arguments);" +
        "    };" +
        "  }" +
        "  if (window.AndroidGoogleAuth && !window.__meetflowNativePickerAdded) {" +
        "    window.__meetflowNativePickerAdded = true;" +
        "    var wireSignInBtn = function() {" +
        "      var gbtn = document.getElementById('gbtn');" +
        "      if (!gbtn || gbtn.dataset.nativeWired === '1') return;" +
        "      gbtn.dataset.nativeWired = '1';" +
        "      gbtn.innerHTML = '<button type=\"button\" id=\"native-phone-picker-btn\" style=\"display:inline-flex;align-items:center;justify-content:center;gap:10px;background:#ffffff;color:#1f2937;border:1px solid #cbd5e1;border-radius:10px;padding:10px 20px;font-weight:700;font-size:14px;cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,0.06);width:100%;max-width:280px;\">' +" +
        "        '<svg width=\"18\" height=\"18\" viewBox=\"0 0 48 48\"><path fill=\"#EA4335\" d=\"M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z\"/><path fill=\"#4285F4\" d=\"M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z\"/><path fill=\"#FBBC05\" d=\"M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z\"/><path fill=\"#34A853\" d=\"M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z\"/></svg>' +" +
        "        '<span>Sign in with Google</span></button>';" +
        "      var btn = document.getElementById('native-phone-picker-btn');" +
        "      if (btn) {" +
        "        btn.addEventListener('click', function(e) {" +
        "          e.preventDefault(); e.stopPropagation();" +
        "          btn.disabled = true; btn.style.opacity = '0.7';" +
        "          btn.querySelector('span').textContent = 'Choosing account...';" +
        "          window.AndroidGoogleAuth.signIn();" +
        "        });" +
        "      }" +
        "    };" +
        "    wireSignInBtn();" +
        "    var obs = new MutationObserver(wireSignInBtn);" +
        "    obs.observe(document.documentElement || document.body, { childList: true, subtree: true });" +
        "  }" +
        "})();";

    private void configureWebSettings(WebView webView) {
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        WebSettings settings = webView.getSettings();
        String ua = settings.getUserAgentString();
        if (ua != null) {
            settings.setUserAgentString(ua.replace("; wv", "").replace(" wv", ""));
        }
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(true);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        credentialManager = CredentialManager.create(this);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            configureWebSettings(webView);

            webView.addJavascriptInterface(new GoogleAuthBridge(), "AndroidGoogleAuth");
            webView.addJavascriptInterface(new BlobDownloadBridge(), "AndroidBlobDownloader");

            webView.setWebViewClient(new BridgeWebViewClient(this.bridge) {
                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    view.evaluateJavascript(WEBVIEW_ENHANCEMENTS_JS, null);
                }
            });

            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                    FrameLayout container = new FrameLayout(MainActivity.this);
                    container.setFitsSystemWindows(true);
                    WebView popupWebView = new WebView(MainActivity.this);
                    configureWebSettings(popupWebView);
                    container.addView(popupWebView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    ));

                    authPopupDialog = new Dialog(MainActivity.this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
                    authPopupDialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
                    authPopupDialog.setContentView(container);
                    authPopupDialog.setOnDismissListener(d -> {
                        CookieManager.getInstance().flush();
                        popupWebView.destroy();
                    });

                    popupWebView.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView wv, WebResourceRequest request) {
                            return false;
                        }
                    });
                    popupWebView.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public void onCloseWindow(WebView window) {
                            if (authPopupDialog != null && authPopupDialog.isShowing()) {
                                authPopupDialog.dismiss();
                            }
                        }
                    });

                    authPopupDialog.show();
                    WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                    transport.setWebView(popupWebView);
                    resultMsg.sendToTarget();
                    return true;
                }

                @Override
                public void onCloseWindow(WebView window) {
                    if (authPopupDialog != null && authPopupDialog.isShowing()) {
                        authPopupDialog.dismiss();
                    }
                }
            });

            webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
                if (url == null) return;
                if (url.startsWith("data:")) {
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    saveDataUrlToDownloads(url, filename, mimetype);
                    return;
                }
                if (url.startsWith("blob:")) {
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    String js = "fetch('" + url.replace("'", "\\'") + "').then(r=>r.blob()).then(b=>{" +
                        "var fr=new FileReader();" +
                        "fr.onloadend=()=>window.AndroidBlobDownloader.saveBase64File(fr.result,'" +
                        filename.replace("'", "\\'") + "',b.type||'');" +
                        "fr.readAsDataURL(b);});";
                    webView.evaluateJavascript(js, null);
                    return;
                }
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    if (mimetype != null && !mimetype.isEmpty()) {
                        request.setMimeType(mimetype);
                    }
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) {
                        request.addRequestHeader("Cookie", cookies);
                    }
                    if (userAgent != null) {
                        request.addRequestHeader("User-Agent", userAgent);
                    }
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    request.setTitle(filename);
                    request.setDescription("Downloading file...");
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm != null) {
                        dm.enqueue(request);
                        Toast.makeText(MainActivity.this, "Downloading " + filename, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Download failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    public void onDestroy() {
        if (authPopupDialog != null && authPopupDialog.isShowing()) {
            authPopupDialog.dismiss();
        }
        authExecutor.shutdownNow();
        super.onDestroy();
    }

    private class GoogleAuthBridge {
        @JavascriptInterface
        public void signIn() {
            runOnUiThread(() -> launchGoogleAccountPicker(true));
        }
    }

    private void launchGoogleAccountPicker(boolean useSignInButtonOption) {
        GetCredentialRequest.Builder reqBuilder = new GetCredentialRequest.Builder();
        if (useSignInButtonOption) {
            reqBuilder.addCredentialOption(
                new GetSignInWithGoogleOption.Builder(GOOGLE_WEB_CLIENT_ID).build()
            );
        } else {
            reqBuilder.addCredentialOption(
                new GetGoogleIdOption.Builder()
                    .setFilterByAuthorizedAccounts(false)
                    .setServerClientId(GOOGLE_WEB_CLIENT_ID)
                    .setAutoSelectEnabled(false)
                    .build()
            );
        }

        credentialManager.getCredentialAsync(
            this,
            reqBuilder.build(),
            new CancellationSignal(),
            authExecutor,
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse result) {
                    Credential credential = result.getCredential();
                    if (credential instanceof CustomCredential
                        && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                        try {
                            GoogleIdTokenCredential googleCred = GoogleIdTokenCredential.createFrom(credential.getData());
                            String idToken = googleCred.getIdToken();
                            runOnUiThread(() -> submitIdTokenToWebApp(idToken));
                            return;
                        } catch (Exception e) {
                            runOnUiThread(() -> resetSignInButton("Sign-in parse error: " + e.getMessage()));
                            return;
                        }
                    }
                    runOnUiThread(() -> resetSignInButton("Unsupported Google credential returned."));
                }

                @Override
                public void onError(@NonNull GetCredentialException e) {
                    if (useSignInButtonOption) {
                        runOnUiThread(() -> launchGoogleAccountPicker(false));
                    } else {
                        String msg = e.getMessage() != null ? e.getMessage() : "Sign-in cancelled";
                        runOnUiThread(() -> resetSignInButton(msg));
                    }
                }
            }
        );
    }

    private void submitIdTokenToWebApp(String idToken) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        String quotedToken = JSONObject.quote(idToken);
        String js =
            "(async function(){" +
            "  try {" +
            "    var r = await fetch('/api/auth/google', {" +
            "      method: 'POST'," +
            "      headers: { 'Content-Type': 'application/json' }," +
            "      body: JSON.stringify({ credential: " + quotedToken + " })" +
            "    });" +
            "    if (!r.ok) {" +
            "      var msg = 'This account is not allowed.';" +
            "      try { var err = await r.json(); if (err && err.error) msg = err.error; } catch(e) {}" +
            "      alert(msg);" +
            "      var b = document.getElementById('native-phone-picker-btn');" +
            "      if (b) { b.disabled = false; b.style.opacity = '1'; b.querySelector('span').textContent = 'Sign in with Google'; }" +
            "      return;" +
            "    }" +
            "    location.reload();" +
            "  } catch(err) {" +
            "    alert('Sign-in failed: ' + err.message);" +
            "    var b = document.getElementById('native-phone-picker-btn');" +
            "    if (b) { b.disabled = false; b.style.opacity = '1'; b.querySelector('span').textContent = 'Sign in with Google'; }" +
            "  }" +
            "})();";
        this.bridge.getWebView().evaluateJavascript(js, null);
    }

    private void resetSignInButton(String message) {
        if (message != null && !message.toLowerCase().contains("cancel")) {
            Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        }
        if (this.bridge != null && this.bridge.getWebView() != null) {
            String js =
                "var b = document.getElementById('native-phone-picker-btn');" +
                "if (b) { b.disabled = false; b.style.opacity = '1'; b.querySelector('span').textContent = 'Sign in with Google'; }";
            this.bridge.getWebView().evaluateJavascript(js, null);
        }
    }

    private class BlobDownloadBridge {
        @JavascriptInterface
        public void saveBase64File(String base64DataUrl, String filename, String mimeType) {
            saveDataUrlToDownloads(base64DataUrl, filename, mimeType);
        }
    }

    private void saveDataUrlToDownloads(String dataUrl, String rawFilename, String rawMimeType) {
        try {
            if (dataUrl == null || !dataUrl.contains(",")) {
                return;
            }
            String header = dataUrl.substring(0, dataUrl.indexOf(","));
            String base64Part = dataUrl.substring(dataUrl.indexOf(",") + 1);
            byte[] bytes = Base64.decode(base64Part, Base64.DEFAULT);

            String mimeType = rawMimeType;
            if ((mimeType == null || mimeType.isEmpty()) && header.startsWith("data:") && header.contains(";")) {
                mimeType = header.substring(5, header.indexOf(";"));
            }
            if (mimeType == null || mimeType.isEmpty()) {
                mimeType = "application/octet-stream";
            }
            String filename = (rawFilename == null || rawFilename.trim().isEmpty())
                ? "MeetFlow_Export.doc"
                : rawFilename.replaceAll("[\\\\/:*?\"<>|]", "_");

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                ContentResolver resolver = getContentResolver();
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out != null) {
                            out.write(bytes);
                        }
                    }
                }
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists() && !dir.mkdirs()) {
                    dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                }
                File outFile = new File(dir, filename);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                }
            }

            final String savedName = filename;
            runOnUiThread(() -> Toast.makeText(
                MainActivity.this,
                "Saved to Downloads: " + savedName,
                Toast.LENGTH_LONG
            ).show());
        } catch (Exception e) {
            final String err = e.getMessage();
            runOnUiThread(() -> Toast.makeText(
                MainActivity.this,
                "Export failed: " + err,
                Toast.LENGTH_SHORT
            ).show());
        }
    }
}
