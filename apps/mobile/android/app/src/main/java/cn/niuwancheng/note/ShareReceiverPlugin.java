package cn.niuwancheng.note;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.text.TextUtils;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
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
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 接收系统分享（ACTION_SEND / ACTION_SEND_MULTIPLE），按 docs/API.md「安卓壳与 Web 的桥接」交给 Web 层。
 *
 * <pre>
 * interface SharedItem { text?: string; subject?: string; files: { path: string; mime: string; name: string }[] }
 * getPending(): Promise<{ items: SharedItem[] }>   // 取出即清空
 * addListener('shareReceived', cb)                 // 运行中收到的分享
 * </pre>
 *
 * 投递规则：每条分享先在后台单线程里处理（图片复制到缓存），再切到 Capacitor 插件线程
 * （addListener / getPending 也在该线程执行）判断：Web 已注册 shareReceived 监听则推送事件，
 * 否则放入待处理队列，二者只取其一，不会重复。getPending 先排进同一个后台单线程、再切到插件线程，
 * 因此会等已到达、仍在复制的分享处理完再返回。
 */
@CapacitorPlugin(name = "ShareReceiver")
public class ShareReceiverPlugin extends Plugin {

    static final String EXTRA_HANDLED = "cn.niuwancheng.note.SHARE_HANDLED";

    private static final String TAG = "ShareReceiver";
    private static final String EVENT = "shareReceived";
    private static final String CACHE_DIR = "shared";
    private static final long MAX_FILE_BYTES = 10L * 1024 * 1024;
    private static final int MAX_FILES = 9;
    private static final long CACHE_TTL_MS = 24L * 60 * 60 * 1000;

    /** 单线程：保证分享按到达顺序处理，且 getPending 排在已到达的分享之后。 */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    /** 只在 Capacitor 插件线程（bridge.execute）读写。 */
    private final List<JSObject> pending = new ArrayList<>();

    @Override
    public void load() {
        worker.execute(this::cleanOldFiles);
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdown();
    }

    /** 冷启动（BridgeActivity.load 会把启动 intent 交给这里）和 onNewIntent 都走这一个入口。 */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        if (intent.getBooleanExtra(EXTRA_HANDLED, false)) return;
        // 标记已处理：同一进程内 Activity 重建时不会再次投递同一条分享
        intent.putExtra(EXTRA_HANDLED, true);

        final String text = charSequenceExtra(intent, Intent.EXTRA_TEXT);
        final String subject = charSequenceExtra(intent, Intent.EXTRA_SUBJECT);
        final String type = intent.getType();
        final List<Uri> uris = collectStreams(intent, action);

        worker.execute(() -> {
            JSObject item = buildItem(text, subject, type, uris);
            if (item == null) {
                Logger.info(TAG, "分享内容为空，已忽略");
                return;
            }
            getBridge().execute(() -> {
                if (hasListeners(EVENT)) {
                    notifyListeners(EVENT, item);
                    Logger.info(TAG, "已推送 shareReceived");
                } else {
                    pending.add(item);
                    Logger.info(TAG, "Web 尚未监听，已放入待处理队列，当前 " + pending.size() + " 条");
                }
            });
        });
    }

    @PluginMethod
    public void getPending(final PluginCall call) {
        // 先排在后台线程的复制任务之后，再回到插件线程取队列
        worker.execute(() -> getBridge().execute(() -> {
            JSArray items = new JSArray();
            for (JSObject item : pending) items.put(item);
            pending.clear();
            Logger.info(TAG, "getPending 取出 " + items.length() + " 条");
            JSObject ret = new JSObject();
            ret.put("items", items);
            call.resolve(ret);
        }));
    }

    // ---- 解析 ----

    private static String charSequenceExtra(Intent intent, String key) {
        // 部分 app 传的是 Spanned，用 getCharSequenceExtra 兼容
        CharSequence cs = intent.getCharSequenceExtra(key);
        if (cs == null) return null;
        String s = cs.toString().trim();
        return s.isEmpty() ? null : s;
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> collectStreams(Intent intent, String action) {
        Set<Uri> out = new LinkedHashSet<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list;
            if (Build.VERSION.SDK_INT >= 33) {
                list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            }
            if (list != null) for (Uri u : list) if (u != null) out.add(u);
        } else {
            Uri u;
            if (Build.VERSION.SDK_INT >= 33) {
                u = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                u = p instanceof Uri ? (Uri) p : null;
            }
            if (u != null) out.add(u);
        }
        // 没有 EXTRA_STREAM 时回退到 ClipData（ShareCompat 会同时写入两处）
        if (out.isEmpty()) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) out.add(u);
                }
            }
        }
        return new ArrayList<>(out);
    }

    private JSObject buildItem(String text, String subject, String intentType, List<Uri> uris) {
        JSArray files = new JSArray();
        int accepted = 0;
        for (Uri uri : uris) {
            if (accepted >= MAX_FILES) {
                Logger.warn(TAG, "超过 " + MAX_FILES + " 张，其余已忽略");
                break;
            }
            JSObject file = copyImage(uri, intentType, accepted);
            if (file != null) {
                files.put(file);
                accepted++;
            }
        }
        if (text == null && subject == null && accepted == 0) return null;

        JSObject item = new JSObject();
        if (text != null) item.put("text", text);
        if (subject != null) item.put("subject", subject);
        item.put("files", files);
        return item;
    }

    // ---- 复制图片 ----

    private JSObject copyImage(Uri uri, String intentType, int index) {
        // 只接受 content://；file:// 可能指向本应用私有文件
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            Logger.warn(TAG, "忽略非 content:// 的地址：" + uri.getScheme());
            return null;
        }
        if (isOwnProvider(uri)) {
            Logger.warn(TAG, "忽略指向本应用 ContentProvider 的地址");
            return null;
        }

        ContentResolver resolver = getContext().getContentResolver();
        String mime = resolver.getType(uri);
        if (mime == null && intentType != null && intentType.startsWith("image/") && !intentType.endsWith("*")) {
            mime = intentType;
        }
        String displayName = queryDisplayName(resolver, uri);
        if (mime == null && displayName != null) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(displayName.replace(' ', '_'));
            if (ext != null) mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
        }
        if (mime == null || !mime.startsWith("image/")) {
            Logger.warn(TAG, "忽略非图片文件：" + mime);
            return null;
        }

        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        if (ext == null) ext = "bin";
        String name = sanitizeName(displayName);
        if (name == null) name = "image-" + (index + 1) + "." + ext;

        File dir = new File(getContext().getCacheDir(), CACHE_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) {
            Logger.error(TAG, "无法创建缓存目录", null);
            return null;
        }
        // 目标文件名由壳生成，不使用来源提供的文件名
        File dest = new File(dir, System.currentTimeMillis() + "-" + index + "." + ext);

        long total = 0;
        boolean ok = false;
        try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(dest)) {
            if (in == null) throw new IOException("openInputStream 返回 null");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > MAX_FILE_BYTES) {
                    Logger.warn(TAG, "图片超过 10MB，已忽略：" + name);
                    break;
                }
                out.write(buf, 0, n);
            }
            ok = total > 0 && total <= MAX_FILE_BYTES;
        } catch (IOException | SecurityException e) {
            Logger.error(TAG, "复制图片失败：" + name, e);
        }
        if (!ok) {
            //noinspection ResultOfMethodCallIgnored
            dest.delete();
            return null;
        }

        JSObject file = new JSObject();
        file.put("path", dest.getAbsolutePath());
        file.put("mime", mime);
        file.put("name", name);
        return file;
    }

    /** 拒绝本应用自己的 ContentProvider（如 FileProvider），避免把应用私有文件当作分享内容读出。 */
    private boolean isOwnProvider(Uri uri) {
        String authority = uri.getAuthority();
        if (authority == null) return true;
        try {
            ProviderInfo info = getContext().getPackageManager().resolveContentProvider(authority, 0);
            return info != null && getContext().getPackageName().equals(info.packageName);
        } catch (Exception e) {
            return false;
        }
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0 && !c.isNull(i)) return c.getString(i);
            }
        } catch (Exception e) {
            Logger.debug(TAG, "读取文件名失败：" + e.getMessage());
        }
        return null;
    }

    /** 只用于返回给 Web 的展示名：去掉路径分隔符和控制字符，限制长度。 */
    private static String sanitizeName(String raw) {
        if (TextUtils.isEmpty(raw)) return null;
        String s = raw.replaceAll("[\\\\/\\p{Cntrl}]", "_").trim();
        if (s.isEmpty() || s.equals(".") || s.equals("..")) return null;
        if (s.length() > 120) s = s.substring(s.length() - 120);
        return s;
    }

    private void cleanOldFiles() {
        File dir = new File(getContext().getCacheDir(), CACHE_DIR);
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - CACHE_TTL_MS;
        for (File f : files) {
            if (f.lastModified() < cutoff) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }
}
