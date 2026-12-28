package cn.niuwancheng.note;

import android.app.Dialog;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 独立登录窗口不挂载 Capacitor 桥。只取 Note 现有的短时登录交接 cookie。 */
@CapacitorPlugin(name = "PersonalLogin")
public class PersonalLoginPlugin extends Plugin {
    private static final String NOTE = "https://note.niuwancheng.cn/note/";
    private static final String CLEAR = "note_sso=; Max-Age=0; Path=/note/; Secure";

    @PluginMethod
    public void login(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Dialog dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_Light_NoActionBar);
            WebView web = new WebView(getActivity());
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            web.getSettings().setAllowFileAccess(false);
            web.getSettings().setAllowContentAccess(false);
            CookieManager cookies = CookieManager.getInstance();
            web.setWebViewClient(new WebViewClient() {
                private boolean complete;

                private boolean receive(String url) {
                    if (complete) return true;
                    if (!url.startsWith(NOTE)) return false;
                    String raw = cookies.getCookie(NOTE);
                    if (raw == null) return false;
                    for (String pair : raw.split("; *")) {
                        if (!pair.startsWith("note_sso=")) continue;
                        complete = true;
                        cookies.setCookie(NOTE, CLEAR);
                        JSObject response = new JSObject();
                        response.put("payload", pair.substring("note_sso=".length()));
                        call.resolve(response);
                        dialog.dismiss();
                        return true;
                    }
                    return false;
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    if (!"https".equals(url.getScheme())) return true;
                    String host = url.getAuthority();
                    if (!"sso.niuwancheng.cn".equals(host) && !"note.niuwancheng.cn".equals(host)) return true;
                    return request.isForMainFrame() && receive(url.toString());
                }

                @Override
                public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                    if (receive(url)) view.stopLoading();
                }
            });
            dialog.setContentView(web);
            dialog.setOnCancelListener(d -> call.reject("cancelled"));
            dialog.setOnDismissListener(d -> web.destroy());
            dialog.show();
            cookies.setCookie(NOTE, CLEAR, ignored -> {
                if (dialog.isShowing()) web.loadUrl(NOTE + "api/v1/auth/sso");
            });
        });
    }
}
