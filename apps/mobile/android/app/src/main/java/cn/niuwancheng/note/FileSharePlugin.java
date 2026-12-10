package cn.niuwancheng.note;

import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Parcelable;
import android.text.TextUtils;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 把「文件」里的文件发给其他应用（微信、QQ、邮件……），0.5.0 起（SHELL_API 3）。契约见 docs/API.md「安卓壳与 Web 的桥接」。
 *
 * <pre>
 * shareFile({ url, name, mime }): Promise<void>   // 下载到缓存后打开系统分享面板；resolve 只表示面板已打开
 * cancel(): Promise<void>                         // 取消正在进行的下载，shareFile 以 "cancelled" 拒绝
 * addListener('shareProgress', cb)                // { received, total }，total 为 0 表示大小未知
 * </pre>
 *
 * 下载由壳完成（不经过 WebView 的 Blob），文件放在 cache/share-out/&lt;时间戳&gt;/&lt;原文件名&gt;：
 * 接收方显示的就是磁盘上的文件名。启动面板后不立刻删（接收方可能还在读），下次加载插件时清掉一天前的。
 */
@CapacitorPlugin(name = "FileShare")
public class FileSharePlugin extends Plugin {

    private static final String TAG = "FileShare";
    private static final String DIR = "share-out";
    private static final long MAX_BYTES = 2L * 1024 * 1024 * 1024;
    private static final long CACHE_TTL_MS = 24L * 60 * 60 * 1000;
    private static final int MAX_REDIRECTS = 5;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean cancelled;
    private volatile HttpURLConnection active;

    @Override
    public void load() {
        worker.execute(this::cleanOld);
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdownNow();
    }

    @PluginMethod
    public void shareFile(final PluginCall call) {
        final String url = call.getString("url");
        final String name = safeName(call.getString("name"));
        String m = call.getString("mime");
        final String mime = TextUtils.isEmpty(m) ? "application/octet-stream" : m;
        if (url == null || !url.startsWith("https://")) {
            call.reject("只支持 https 地址", "bad_url");
            return;
        }
        cancelled = false;
        worker.execute(() -> {
            // 上一次分享的文件：接收方早已读完，半小时前的就清掉，大文件不在缓存里堆积
            cleanOlderThan(30L * 60 * 1000);
            File dir = new File(new File(getContext().getCacheDir(), DIR), String.valueOf(System.currentTimeMillis()));
            File dest = new File(dir, name);
            try {
                if (!dir.mkdirs()) throw new UserError("无法写入手机缓存");
                download(url, dest);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", dest);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                // ClipData 让读权限跟着选择器传给最终选中的应用
                send.setClipData(ClipData.newUri(getContext().getContentResolver(), name, uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "发送到");
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                // 笔记自己也能接收任意文件，这里不列出自己
                chooser.putExtra(
                    Intent.EXTRA_EXCLUDE_COMPONENTS,
                    new Parcelable[] { new ComponentName(getContext(), MainActivity.class) }
                );
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(chooser);
                        call.resolve();
                    } catch (Exception e) {
                        Logger.error(TAG, "打开分享面板失败", e);
                        call.reject("打开分享面板失败", "chooser_failed");
                    }
                });
            } catch (Exception e) {
                deleteTree(dir);
                if (cancelled) {
                    call.reject("已取消", "cancelled");
                } else {
                    Logger.error(TAG, "下载失败：" + e, null);
                    String code = e instanceof TooLarge ? "too_large" : "download_failed";
                    // 只把自己写的中文原因给用户看；系统异常（域名解析、超时等）统一说网络问题
                    String why = e instanceof UserError ? e.getMessage() : "网络连接失败，请稍后重试";
                    call.reject(why, code);
                }
            } finally {
                active = null;
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        HttpURLConnection c = active;
        if (c != null) c.disconnect();
        call.resolve();
    }

    /** 消息可以直接给用户看的错误。 */
    private static class UserError extends IOException {
        UserError(String msg) {
            super(msg);
        }
    }

    private static final class TooLarge extends UserError {
        TooLarge() {
            super("文件太大，不能通过分享发送");
        }
    }

    private void download(String url, File dest) throws IOException {
        HttpURLConnection c = null;
        String at = url;
        for (int i = 0; ; i++) {
            c = (HttpURLConnection) new URL(at).openConnection();
            c.setConnectTimeout(15_000);
            c.setReadTimeout(30_000);
            c.setInstanceFollowRedirects(false);
            active = c;
            if (cancelled) throw new InterruptedIOException("cancelled");
            int status = c.getResponseCode();
            if (status >= 300 && status < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || i >= MAX_REDIRECTS) throw new UserError("下载地址跳转过多");
                at = new URL(new URL(at), loc).toString();
                // 对象存储的预签名地址也必须是 https
                if (!at.startsWith("https://")) throw new UserError("下载地址不安全");
                continue;
            }
            if (status != 200) {
                c.disconnect();
                throw new UserError(status == 403 || status == 404 ? "下载链接已失效，请刷新列表后重试" : "服务器暂时无法下载（" + status + "）");
            }
            break;
        }
        long total = c.getContentLengthLong();
        if (total > MAX_BYTES) {
            c.disconnect();
            throw new TooLarge();
        }
        if (total > 0 && dest.getParentFile().getUsableSpace() < total + 64L * 1024 * 1024) {
            c.disconnect();
            throw new UserError("手机存储空间不足");
        }
        long got = 0;
        long last = 0;
        report(0, total);
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
            byte[] b = new byte[64 * 1024];
            int n;
            while ((n = in.read(b)) != -1) {
                if (cancelled) throw new InterruptedIOException("cancelled");
                got += n;
                if (got > MAX_BYTES) throw new TooLarge();
                out.write(b, 0, n);
                if (got - last > 256 * 1024) {
                    last = got;
                    report(got, total);
                }
            }
        } finally {
            c.disconnect();
        }
        if (cancelled) throw new InterruptedIOException("cancelled");
        if (total > 0 && got != total) throw new UserError("下载不完整，请重试");
        report(got, total);
    }

    private void report(long received, long total) {
        JSObject ev = new JSObject();
        ev.put("received", received);
        ev.put("total", Math.max(total, 0));
        notifyListeners("shareProgress", ev);
    }

    /** 磁盘上的文件名就是对方看到的名字：去掉路径分隔符和控制字符，按 UTF-8 字节截断并保留扩展名。 */
    static String safeName(String raw) {
        String s = raw == null ? "" : raw.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        while (s.startsWith(".")) s = s.substring(1);
        if (s.isEmpty()) s = "file";
        int dot = s.lastIndexOf('.');
        String ext = dot > 0 && s.length() - dot <= 16 ? s.substring(dot) : "";
        String base = ext.isEmpty() ? s : s.substring(0, dot);
        int budget = 200 - ext.getBytes(StandardCharsets.UTF_8).length;
        while (base.getBytes(StandardCharsets.UTF_8).length > budget) {
            base = base.substring(0, base.offsetByCodePoints(0, base.codePointCount(0, base.length()) - 1));
        }
        if (base.isEmpty()) base = "file";
        return base + ext;
    }

    private void cleanOld() {
        cleanOlderThan(CACHE_TTL_MS);
    }

    private void cleanOlderThan(long age) {
        File[] dirs = new File(getContext().getCacheDir(), DIR).listFiles();
        if (dirs == null) return;
        long cutoff = System.currentTimeMillis() - age;
        for (File d : dirs) if (d.lastModified() < cutoff) deleteTree(d);
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
