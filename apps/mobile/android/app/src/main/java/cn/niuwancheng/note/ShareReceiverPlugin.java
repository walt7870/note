package cn.niuwancheng.note;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.text.TextUtils;
import android.view.DragAndDropPermissions;
import android.view.DragEvent;
import android.view.View;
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
 * interface SharedItem {
 *   text?: string; subject?: string;
 *   files: { path: string; mime: string; name: string; size: number }[];
 *   skipped?: { name: string; reason: 'too_large' | 'unreadable' | 'too_many' }[];   // 0.5.0 起
 * }
 * getPending(): Promise<{ items: SharedItem[] }>   // 取出即清空
 * release({ paths }): Promise<void>                // 0.5.0 起：上传完后删掉缓存里的副本（只删 cache/shared 下的）
 * addListener('shareReceived', cb)                 // 运行中收到的分享
 * addListener('shareReceiving', cb)                // 0.5.0 起：{ active, count }，大文件复制期间显示「正在接收」
 * addListener('dropState', cb)                     // 拖放过程：{ active, over }，用于显示「松手保存」
 * </pre>
 *
 * <p>0.5.0 起接收任意类型的文件（系统分享、「用其他应用打开」即 ACTION_VIEW）：图片照旧进「保存分享」，
 * 其他文件由 Web 存进「文件」。单个文件最多 1 GB，一次最多 20 个；收不下的写进 skipped，不再静默丢弃。</p>
 *
 * <p>拖放：分屏或小窗时，从其他应用拖进来的文字、链接、图片（vivo 超级拖放、系统拖放）
 * 与分享走同一条投递路径，SharedItem 额外带 {@code via: "drop"}。</p>
 *
 * 投递规则：每条分享先在后台单线程里处理（文件复制到缓存），再切到 Capacitor 插件线程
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
    private static final long MAX_FILE_BYTES = 1024L * 1024 * 1024;
    private static final String DROP_EVENT = "dropState";
    private static final String RECEIVING_EVENT = "shareReceiving";
    private static final int MAX_FILES = 20;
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
        boolean processText = Intent.ACTION_PROCESS_TEXT.equals(action);
        boolean view = Intent.ACTION_VIEW.equals(action);
        if (!processText && !view && !Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        // 「用其他应用打开」只处理 content:// 文件，其他（如以后的深链接）不当分享
        if (view && (intent.getData() == null || !ContentResolver.SCHEME_CONTENT.equals(intent.getData().getScheme()))) return;
        // 文件夹不是文件（intent-filter 已不匹配，这里再挡一次）
        if (view && intent.getType() != null && intent.getType().startsWith("vnd.android.document/")) return;
        if (intent.getBooleanExtra(EXTRA_HANDLED, false)) return;
        // 标记已处理：同一进程内 Activity 重建时不会再次投递同一条分享
        intent.putExtra(EXTRA_HANDLED, true);

        if (processText) {
            // 选中文字 →「存到笔记」：只取文字，不回写（不调用 setResult），来源应用的选区保持不变
            final String selected = charSequenceExtra(intent, Intent.EXTRA_PROCESS_TEXT);
            worker.execute(() -> {
                JSObject item = buildItem(selected, null, null, new ArrayList<>());
                if (item != null) item.put("via", "select");
                deliver(item);
            });
            return;
        }

        final String text = view ? null : charSequenceExtra(intent, Intent.EXTRA_TEXT);
        final String subject = view ? null : charSequenceExtra(intent, Intent.EXTRA_SUBJECT);
        final String type = intent.getType();
        final List<Uri> uris;
        if (view) {
            uris = new ArrayList<>();
            uris.add(intent.getData());
        } else {
            uris = collectStreams(intent, action);
        }

        worker.execute(() -> deliver(buildItem(text, subject, type, uris)));
    }

    /** 在后台线程调用：推给 Web，Web 还没监听时放进待处理队列。 */
    private void deliver(JSObject item) {
        if (item == null) {
            Logger.info(TAG, "内容为空，已忽略");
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
    }

    // ---- 拖放 ----

    /** 拖动的内容里有我们能收的类型：文字（含网页、链接）或图片。 */
    private static boolean acceptable(ClipDescription d) {
        if (d == null) return false;
        return d.hasMimeType("text/*") || d.hasMimeType("image/*") || d.hasMimeType(ClipDescription.MIMETYPE_TEXT_URILIST);
    }

    private void dropState(boolean active, boolean over) {
        JSObject s = new JSObject();
        s.put("active", active);
        s.put("over", over);
        notifyListeners(DROP_EVENT, s);
    }

    /**
     * 由 MainActivity 挂到 WebView 上的拖放监听调用（主线程）。整个窗口都是落点：
     * 拖进来的内容统一交给 Web 的「保存分享」确认页，不直接插进正在编辑的正文。
     */
    boolean onDrag(View view, DragEvent event) {
        switch (event.getAction()) {
            case DragEvent.ACTION_DRAG_STARTED:
                if (!acceptable(event.getClipDescription())) return false;
                dropState(true, false);
                return true;
            case DragEvent.ACTION_DRAG_ENTERED:
                dropState(true, true);
                return true;
            case DragEvent.ACTION_DRAG_LOCATION:
                return true;
            case DragEvent.ACTION_DRAG_EXITED:
                dropState(true, false);
                return true;
            case DragEvent.ACTION_DRAG_ENDED:
                dropState(false, false);
                return true;
            case DragEvent.ACTION_DROP:
                dropState(false, false);
                return acceptDrop(event);
            default:
                return false;
        }
    }

    private boolean acceptDrop(DragEvent event) {
        ClipData clip = event.getClipData();
        if (clip == null || clip.getItemCount() == 0) return false;
        Activity activity = getActivity();
        // 读其他应用的 content:// 需要这次拖放的临时授权；复制完再释放
        final DragAndDropPermissions perms = activity != null ? activity.requestDragAndDropPermissions(event) : null;

        StringBuilder text = new StringBuilder();
        List<Uri> uris = new ArrayList<>();
        for (int i = 0; i < clip.getItemCount(); i++) {
            ClipData.Item it = clip.getItemAt(i);
            if (it.getUri() != null) {
                uris.add(it.getUri());
                continue;
            }
            CharSequence t = it.getText();
            if (t == null && it.getHtmlText() != null) t = it.coerceToText(getContext());
            if (t == null && it.getIntent() != null) t = it.getIntent().getDataString();
            if (t != null && t.toString().trim().length() > 0) {
                if (text.length() > 0) text.append('\n');
                text.append(t.toString().trim());
            }
        }
        ClipDescription d = clip.getDescription();
        String label = d != null && d.getLabel() != null ? d.getLabel().toString().trim() : null;
        final String body = text.length() > 0 ? text.toString() : null;
        // 来源应用给的标签有时就是正文本身，和正文一样时不当标题
        final String subject = label != null && !label.isEmpty() && !label.equals(body) && label.length() <= 120 ? label : null;
        final String type = d != null && d.getMimeTypeCount() == 1 ? d.getMimeType(0) : null;

        worker.execute(() -> {
            JSObject item;
            try {
                item = buildItem(body, subject, type, uris);
            } finally {
                if (perms != null) perms.release();
            }
            if (item != null) item.put("via", "drop");
            deliver(item);
        });
        return body != null || !uris.isEmpty();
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
        JSArray skipped = new JSArray();
        int accepted = 0;
        if (!uris.isEmpty()) receiving(true, uris.size());
        try {
            for (Uri uri : uris) {
                if (accepted >= MAX_FILES) {
                    Logger.warn(TAG, "超过 " + MAX_FILES + " 个，其余已忽略");
                    skipped.put(skip(queryDisplayName(getContext().getContentResolver(), uri), "too_many"));
                    continue;
                }
                JSObject file = copyFile(uri, intentType, accepted, skipped);
                if (file != null) {
                    files.put(file);
                    accepted++;
                }
            }
        } finally {
            if (!uris.isEmpty()) receiving(false, 0);
        }
        if (text == null && subject == null && accepted == 0 && skipped.length() == 0) return null;

        JSObject item = new JSObject();
        if (text != null) item.put("text", text);
        if (subject != null) item.put("subject", subject);
        item.put("files", files);
        if (skipped.length() > 0) item.put("skipped", skipped);
        return item;
    }

    private void receiving(boolean active, int count) {
        JSObject s = new JSObject();
        s.put("active", active);
        s.put("count", count);
        notifyListeners(RECEIVING_EVENT, s);
    }

    private static JSObject skip(String name, String reason) {
        JSObject o = new JSObject();
        String n = sanitizeName(name);
        o.put("name", n != null ? n : "文件");
        o.put("reason", reason);
        return o;
    }

    @PluginMethod
    public void release(PluginCall call) {
        JSArray paths = call.getArray("paths");
        File dir = new File(getContext().getCacheDir(), CACHE_DIR);
        int n = 0;
        if (paths != null) {
            for (int i = 0; i < paths.length(); i++) {
                String p = paths.optString(i, null);
                if (p == null) continue;
                File f = new File(p);
                // 只删自己复制进 cache/shared 的文件
                try {
                    if (dir.getCanonicalPath().equals(f.getCanonicalFile().getParent()) && f.delete()) n++;
                } catch (IOException ignored) {
                    // 路径无法解析就不删
                }
            }
        }
        Logger.info(TAG, "已删除 " + n + " 个已上传的分享副本");
        call.resolve();
    }

    // ---- 复制文件 ----

    private JSObject copyFile(Uri uri, String intentType, int index, JSArray skipped) {
        // 只接受 content://；file:// 可能指向本应用私有文件
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            Logger.warn(TAG, "忽略非 content:// 的地址：" + uri.getScheme());
            skipped.put(skip(uri.getLastPathSegment(), "unreadable"));
            return null;
        }
        if (isOwnProvider(uri)) {
            Logger.warn(TAG, "忽略指向本应用 ContentProvider 的地址");
            return null;
        }

        ContentResolver resolver = getContext().getContentResolver();
        String mime = resolver.getType(uri);
        if ((mime == null || mime.equals("application/octet-stream")) && intentType != null && !intentType.endsWith("*")) {
            mime = intentType;
        }
        String displayName = queryDisplayName(resolver, uri);
        if ((mime == null || mime.equals("application/octet-stream")) && displayName != null) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(displayName.replace(' ', '_'));
            String guess = ext != null ? MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT)) : null;
            if (guess != null) mime = guess;
        }
        if (mime == null) mime = "application/octet-stream";

        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        if (ext == null) ext = "bin";
        String name = sanitizeName(displayName);
        if (name == null) name = (mime.startsWith("image/") ? "image-" : "file-") + (index + 1) + "." + ext;

        File dir = new File(getContext().getCacheDir(), CACHE_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) {
            Logger.error(TAG, "无法创建缓存目录", null);
            return null;
        }
        // 目标文件名由壳生成，不使用来源提供的文件名
        File dest = new File(dir, System.currentTimeMillis() + "-" + index + "." + ext);

        long total = 0;
        boolean ok = false;
        String reason = "unreadable";
        try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(dest)) {
            if (in == null) throw new IOException("openInputStream 返回 null");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > MAX_FILE_BYTES) {
                    Logger.warn(TAG, "超过 1GB，已忽略：" + name);
                    reason = "too_large";
                    break;
                }
                out.write(buf, 0, n);
            }
            ok = total > 0 && total <= MAX_FILE_BYTES;
        } catch (IOException | SecurityException e) {
            Logger.error(TAG, "复制文件失败：" + name, e);
        }
        if (!ok) {
            //noinspection ResultOfMethodCallIgnored
            dest.delete();
            skipped.put(skip(name, reason));
            return null;
        }

        JSObject file = new JSObject();
        file.put("path", dest.getAbsolutePath());
        file.put("mime", mime);
        file.put("name", name);
        file.put("size", total);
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
