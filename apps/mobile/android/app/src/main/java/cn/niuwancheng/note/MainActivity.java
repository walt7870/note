package cn.niuwancheng.note;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 插件必须在 super.onCreate 之前注册：Bridge 在其中创建，并立即把启动 intent 交给插件
        registerPlugin(ShareReceiverPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(FileSharePlugin.class);
        registerPlugin(TransferDocumentPlugin.class);
        registerPlugin(PersonalLoginPlugin.class);
        // 决定这次用哪个界面（安装包自带 / 已下载的新界面包 / 试用失败回滚），必须在 Bridge 读取 serverBasePath 之前
        AppUpdatePlugin.prepare(this);

        // 进程被回收后恢复、或从最近任务重新打开时，系统会再次带上当初的分享 intent，不能重复投递
        Intent launch = getIntent();
        if (launch != null
            && (savedInstanceState != null || (launch.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0)) {
            launch.putExtra(ShareReceiverPlugin.EXTRA_HANDLED, true);
        }

        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // 分屏 / 小窗时从其他应用拖进来（vivo 超级拖放等）：整个窗口都是落点，交给 ShareReceiver
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null) {
            web.setOnDragListener((v, event) -> {
                com.getcapacitor.PluginHandle h = bridge.getPlugin("ShareReceiver");
                return h != null && ((ShareReceiverPlugin) h.getInstance()).onDrag(v, event);
            });
        }

        // 返回键：WebView 有历史就后退，否则退出。
        // 注意：没有用户手势的脚本跳转（如收到分享后自动改 hash）在 WebView 113 上实测不会留下可后退的记录
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView webView = bridge != null ? bridge.getWebView() : null;
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        finish();
                    }
                }
            }
        );
    }

    @Override
    protected void onNewIntent(Intent intent) {
        // singleTask：应用已在运行时分享进来走这里；更新 getIntent 便于后续读取
        setIntent(intent);
        super.onNewIntent(intent);
    }
}
