package cn.niuwancheng.note;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

/**
 * 应用内更新，两件事：
 *
 * <p><b>界面包热更新</b>：界面（apps/web 的构建产物）每次部署都会在服务器上生成
 * {@code app-update/bundle.json} 和对应 zip。启动后在后台下载、校验 sha256、解压到 files/bundles/&lt;id&gt;，
 * 下次冷启动时切换（或 Web 调 applyNow 立即切换）。切换用 Capacitor 自带的 serverBasePath，
 * 页面来源仍是 https://localhost，登录、离线速记、待确认分享都不受影响。</p>
 *
 * <ul>
 *   <li>新包先处于「试用」：Web 启动成功后调用 ready() 确认；20 秒内没确认、或连续两次冷启动都没确认，
 *       就回到上一个确认过的包（或安装包自带的界面），并把这个包拉黑，不再下载。</li>
 *   <li>只接受比当前更新（built_at 更大）的包；包里声明的 min_shell_api 高于本壳时不下载（需要新原生能力的界面等装新 APK）。</li>
 *   <li>安装新 APK 后一律回到安装包自带的界面，旧的下载全部删掉（Capacitor 本身也会这样做）。</li>
 *   <li>只从固定地址下载，解压时防目录穿越，限制大小和文件数。</li>
 * </ul>
 *
 * <p><b>APK 一键更新</b>：installApk 下载发布页的 APK，核对 sha256、包名、版本号更高、签名证书与已安装的一致，
 * 再交给系统安装界面（需要用户允许「安装未知应用」，并在安装界面点一次确认）。</p>
 *
 * <pre>
 * ready(): Promise&lt;Info&gt;          // 界面启动成功后调用
 * info(): Promise&lt;Info&gt;
 * checkBundle(): Promise&lt;{ status: 'ready' | 'latest' | 'failed', id? }&gt;
 * applyNow(): Promise&lt;void&gt;       // 有已下载的界面包时立即切换（会重新加载页面）
 * installApk({ file, sha256, version_code }): Promise&lt;void&gt;   // 失败时 code：need_permission / not_newer / bad_package / network
 * addListener('bundleReady', cb)    // 新界面包已下载好
 * addListener('apkProgress', cb)    // { received, total }
 * </pre>
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    /** 本壳提供的原生能力版本。界面包要求更高时不会下载。改动插件契约时加一。 */
    static final int SHELL_API = 5; // 快传扫码的相机权限

    private static final String TAG = "AppUpdate";
    private static final String BASE = "https://www.niuwancheng.cn/note/";
    private static final String BUNDLE_MANIFEST = BASE + "app-update/bundle.json";
    private static final String PREFS = "NoteAppUpdate";
    private static final String CAP_PREFS = com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME;
    private static final String CAP_PATH = com.getcapacitor.plugin.WebView.CAP_SERVER_PATH;
    private static final long WATCHDOG_MS = 20_000;
    private static final int MAX_TRIAL_LAUNCHES = 2;
    private static final long MAX_BUNDLE_ZIP = 40L * 1024 * 1024;
    private static final long MAX_BUNDLE_UNZIPPED = 120L * 1024 * 1024;
    private static final int MAX_BUNDLE_ENTRIES = 5000;
    private static final long MAX_APK = 150L * 1024 * 1024;

    private static final Pattern ID = Pattern.compile("^[0-9]{10,16}-[0-9a-z]{4,40}$");
    private static final Pattern BUNDLE_FILE = Pattern.compile("^bundle-[0-9a-z-]{8,80}\\.zip$");
    private static final Pattern APK_FILE = Pattern.compile("^[A-Za-z0-9._-]+\\.apk$");
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean confirmed = false;

    // ---------------- 冷启动：在 Bridge 创建之前决定用哪个界面 ----------------

    /** 由 MainActivity 在 super.onCreate 之前调用：处理 APK 升级、试用失败回滚、切换到已下载的新包。 */
    static void prepare(Context ctx) {
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long code = apkVersionCode(ctx);
        if (p.getLong("apk_code", -1) != code) {
            // 新装或升级了 APK：回到安装包自带的界面，旧下载全部清掉（黑名单也清，新壳可能修好了问题）
            p.edit().clear().putLong("apk_code", code).apply();
            deleteTree(bundlesDir(ctx));
            setCapPath(ctx, null);
            Logger.info(TAG, "APK 版本变化，使用安装包自带的界面");
            return;
        }
        SharedPreferences.Editor e = p.edit();
        String trial = p.getString("trial", null);
        if (trial != null) {
            int launches = p.getInt("trial_launches", 0);
            if (launches >= MAX_TRIAL_LAUNCHES) {
                Logger.warn(TAG, "界面包 " + trial + " 连续 " + launches + " 次启动都没有确认，回滚");
                rollbackPrefs(p, e, trial);
            } else {
                e.putInt("trial_launches", launches + 1);
            }
        }
        String pending = p.getString("pending", null);
        if (pending != null && p.getString("trial", null) == null) {
            if (!isBlacklisted(p, pending) && new File(bundleDir(ctx, pending), "index.html").isFile()) {
                e.putString("current", pending).putLong("current_at", p.getLong("pending_at", 0));
                e.putString("trial", pending).putInt("trial_launches", 1);
                Logger.info(TAG, "切换到新界面包（试用）：" + pending);
            }
            e.remove("pending").remove("pending_at");
        }
        e.commit();
        String current = p.getString("current", null);
        setCapPath(ctx, current != null ? bundleDir(ctx, current).getAbsolutePath() : null);
    }

    /** 回滚：拉黑试用包，current 回到上一个确认过的包（没有就用安装包自带的）。只改 Editor，调用方负责提交。 */
    private static void rollbackPrefs(SharedPreferences p, SharedPreferences.Editor e, String bad) {
        Set<String> bl = new HashSet<>(Arrays.asList(p.getString("blacklist", "").split(",")));
        bl.remove("");
        bl.add(bad);
        e.putString("blacklist", String.join(",", bl));
        String good = p.getString("good", null);
        if (good != null) e.putString("current", good).putLong("current_at", p.getLong("good_at", 0));
        else e.remove("current").remove("current_at");
        e.remove("trial").remove("trial_launches");
    }

    private static boolean isBlacklisted(SharedPreferences p, String id) {
        return Arrays.asList(p.getString("blacklist", "").split(",")).contains(id);
    }

    private static void setCapPath(Context ctx, String path) {
        SharedPreferences.Editor e = ctx.getSharedPreferences(CAP_PREFS, Context.MODE_PRIVATE).edit();
        if (path == null) e.remove(CAP_PATH);
        else e.putString(CAP_PATH, path);
        e.commit();
    }

    // ---------------- 插件生命周期 ----------------

    @Override
    public void load() {
        SharedPreferences p = prefs();
        if (p.getString("trial", null) != null) scheduleWatchdog();
        // 稍后在后台检查新界面包，不和首屏抢网络
        main.postDelayed(() -> worker.execute(() -> checkBundleInternal(false)), 5000);
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdown();
    }

    private void scheduleWatchdog() {
        confirmed = false;
        main.postDelayed(() -> {
            if (confirmed) return;
            SharedPreferences p = prefs();
            String trial = p.getString("trial", null);
            if (trial == null) return;
            Logger.warn(TAG, "界面包 " + trial + " 启动 " + WATCHDOG_MS / 1000 + " 秒内没有确认，回滚");
            SharedPreferences.Editor e = p.edit();
            rollbackPrefs(p, e, trial);
            e.commit();
            String current = p.getString("current", null);
            if (current != null) {
                String dir = bundleDir(getContext(), current).getAbsolutePath();
                setCapPath(getContext(), dir);
                getBridge().setServerBasePath(dir);
            } else {
                setCapPath(getContext(), null);
                getBridge().setServerAssetPath("public");
            }
        }, WATCHDOG_MS);
    }

    // ---------------- Web 调用 ----------------

    @PluginMethod
    public void ready(PluginCall call) {
        confirmed = true;
        SharedPreferences p = prefs();
        String trial = p.getString("trial", null);
        if (trial != null && trial.equals(p.getString("current", null))) {
            p.edit()
                .putString("good", trial)
                .putLong("good_at", p.getLong("current_at", 0))
                .remove("trial")
                .remove("trial_launches")
                .commit();
            Logger.info(TAG, "界面包已确认：" + trial);
            worker.execute(this::cleanBundles);
        }
        call.resolve(info());
    }

    @PluginMethod
    public void info(PluginCall call) {
        call.resolve(info());
    }

    @PluginMethod
    public void checkBundle(PluginCall call) {
        worker.execute(() -> {
            JSObject r = new JSObject();
            r.put("status", checkBundleInternal(true));
            String pending = prefs().getString("pending", null);
            if (pending != null) r.put("id", pending);
            call.resolve(r);
        });
    }

    @PluginMethod
    public void applyNow(PluginCall call) {
        SharedPreferences p = prefs();
        String pending = p.getString("pending", null);
        if (pending == null || isBlacklisted(p, pending) || !new File(bundleDir(getContext(), pending), "index.html").isFile()) {
            call.reject("没有可用的新界面", "no_pending");
            return;
        }
        p.edit()
            .putString("current", pending)
            .putLong("current_at", p.getLong("pending_at", 0))
            .putString("trial", pending)
            .putInt("trial_launches", 1)
            .remove("pending")
            .remove("pending_at")
            .commit();
        String dir = bundleDir(getContext(), pending).getAbsolutePath();
        setCapPath(getContext(), dir);
        call.resolve();
        Logger.info(TAG, "立即切换到界面包（试用）：" + pending);
        scheduleWatchdog();
        getBridge().setServerBasePath(dir);
    }

    private JSObject info() {
        SharedPreferences p = prefs();
        JSObject o = new JSObject();
        o.put("shell_api", SHELL_API);
        o.put("apk_version_code", apkVersionCode(getContext()));
        String builtin = builtinId();
        o.put("builtin_id", builtin);
        String current = p.getString("current", null);
        o.put("bundle_id", current != null ? current : builtin);
        o.put("pending_id", p.getString("pending", null));
        o.put("trial", p.getString("trial", null) != null);
        return o;
    }

    // ---------------- 界面包：检查、下载、校验、解压 ----------------

    /** 在 worker 线程执行。返回 ready（有已下载好的新包）、latest、failed。 */
    private String checkBundleInternal(boolean manual) {
        SharedPreferences p = prefs();
        try {
            JSONObject m = new JSONObject(new String(fetch(BUNDLE_MANIFEST, 64 * 1024), StandardCharsets.UTF_8));
            String id = m.optString("id");
            String file = m.optString("file");
            String sha = m.optString("sha256").toLowerCase(Locale.ROOT);
            long builtAt = m.optLong("built_at", 0);
            int minShell = m.optInt("min_shell_api", 1);
            if (!ID.matcher(id).matches() || !BUNDLE_FILE.matcher(file).matches() || !SHA256.matcher(sha).matches() || builtAt <= 0) {
                Logger.warn(TAG, "bundle.json 格式不对，忽略");
                return "failed";
            }
            if (minShell > SHELL_API) {
                Logger.info(TAG, "新界面需要更新的安装包（shell_api " + minShell + "），跳过");
                return "latest";
            }
            long newest = Math.max(builtinBuiltAt(), Math.max(p.getLong("current_at", 0), p.getLong("pending_at", 0)));
            if (builtAt <= newest || id.equals(p.getString("current", null))) return p.getString("pending", null) != null ? "ready" : "latest";
            if (isBlacklisted(p, id)) {
                Logger.info(TAG, "界面包 " + id + " 之前启动失败过，跳过");
                return "latest";
            }
            File root = bundlesDir(getContext());
            if (!root.isDirectory() && !root.mkdirs()) throw new IOException("无法创建 bundles 目录");
            File zip = new File(root, ".download.zip");
            download(BASE + "app-update/" + file, zip, MAX_BUNDLE_ZIP, null);
            if (!sha.equals(sha256(zip))) {
                //noinspection ResultOfMethodCallIgnored
                zip.delete();
                Logger.warn(TAG, "界面包校验和不符，丢弃");
                return "failed";
            }
            File tmp = new File(root, ".unzip");
            deleteTree(tmp);
            unzip(zip, tmp);
            //noinspection ResultOfMethodCallIgnored
            zip.delete();
            JSONObject info = new JSONObject(new String(readAll(new File(tmp, "build-info.json"), 4096), StandardCharsets.UTF_8));
            if (!new File(tmp, "index.html").isFile() || !id.equals(info.optString("id"))) {
                deleteTree(tmp);
                Logger.warn(TAG, "界面包内容不完整或版本不符，丢弃");
                return "failed";
            }
            File dest = bundleDir(getContext(), id);
            deleteTree(dest);
            if (!tmp.renameTo(dest)) throw new IOException("无法移动界面包");
            String old = p.getString("pending", null);
            p.edit().putString("pending", id).putLong("pending_at", builtAt).commit();
            if (old != null && !old.equals(id)) deleteTree(bundleDir(getContext(), old));
            Logger.info(TAG, "新界面包已就绪：" + id + (manual ? "（手动检查）" : ""));
            JSObject ev = new JSObject();
            ev.put("id", id);
            notifyListeners("bundleReady", ev);
            return "ready";
        } catch (Exception ex) {
            Logger.info(TAG, "检查界面包失败：" + ex.getMessage());
            return "failed";
        }
    }

    /** 删掉 current、good、pending、trial 以外的界面包。 */
    private void cleanBundles() {
        SharedPreferences p = prefs();
        Set<String> keep = new HashSet<>();
        for (String k : new String[] { "current", "good", "pending", "trial" }) {
            String v = p.getString(k, null);
            if (v != null) keep.add(v);
        }
        File[] dirs = bundlesDir(getContext()).listFiles();
        if (dirs == null) return;
        for (File d : dirs) if (!keep.contains(d.getName())) deleteTree(d);
    }

    private static void unzip(File zip, File dest) throws IOException {
        if (!dest.mkdirs()) throw new IOException("无法创建解压目录");
        String root = dest.getCanonicalPath() + File.separator;
        long total = 0;
        int count = 0;
        byte[] buf = new byte[64 * 1024];
        try (ZipInputStream in = new ZipInputStream(new FileInputStream(zip))) {
            ZipEntry entry;
            while ((entry = in.getNextEntry()) != null) {
                if (++count > MAX_BUNDLE_ENTRIES) throw new IOException("文件太多");
                File out = new File(dest, entry.getName());
                // 防目录穿越：解压目标必须在 dest 里面
                if (!out.getCanonicalPath().startsWith(root)) throw new IOException("非法路径：" + entry.getName());
                if (entry.isDirectory()) {
                    if (!out.isDirectory() && !out.mkdirs()) throw new IOException("无法创建目录");
                    continue;
                }
                File parent = out.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IOException("无法创建目录");
                try (OutputStream o = new FileOutputStream(out)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_BUNDLE_UNZIPPED) throw new IOException("解压后太大");
                        o.write(buf, 0, n);
                    }
                }
            }
        }
    }

    // ---------------- APK 一键更新 ----------------

    @PluginMethod
    public void installApk(PluginCall call) {
        final String file = call.getString("file", "");
        final String sha = call.getString("sha256", "").toLowerCase(Locale.ROOT);
        final Integer codeArg = call.getInt("version_code");
        final long code = codeArg == null ? 0 : codeArg;
        if (!APK_FILE.matcher(file).matches() || !SHA256.matcher(sha).matches() || code <= 0) {
            call.reject("安装包信息不完整", "bad_package");
            return;
        }
        final Context ctx = getContext();
        if (code <= apkVersionCode(ctx)) {
            call.reject("已经是这个版本或更新的版本", "not_newer");
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                ctx.startActivity(i);
            } catch (Exception ignored) {
                // 个别系统没有这个设置页，交给 Web 提示去发布页下载
            }
            call.reject("需要允许「笔记」安装应用", "need_permission");
            return;
        }
        worker.execute(() -> {
            File dir = new File(ctx.getCacheDir(), "updates");
            deleteTree(dir);
            if (!dir.mkdirs()) {
                call.reject("无法创建下载目录", "network");
                return;
            }
            File apk = new File(dir, file);
            try {
                download(BASE + "download/" + file, apk, MAX_APK, (got, total) -> {
                    JSObject ev = new JSObject();
                    ev.put("received", got);
                    ev.put("total", total);
                    notifyListeners("apkProgress", ev);
                });
            } catch (IOException ex) {
                call.reject("下载失败：" + ex.getMessage(), "network");
                return;
            }
            String problem = verifyApk(ctx, apk, sha, code);
            if (problem != null) {
                deleteTree(dir);
                Logger.warn(TAG, "安装包校验失败：" + problem);
                call.reject(problem, "bad_package");
                return;
            }
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            main.post(() -> {
                try {
                    ctx.startActivity(i);
                    call.resolve();
                } catch (Exception ex) {
                    call.reject("无法打开系统安装界面", "bad_package");
                }
            });
        });
    }

    /** 返回 null 表示通过；否则是给用户看的原因。 */
    @SuppressWarnings("deprecation")
    private static String verifyApk(Context ctx, File apk, String sha, long code) {
        try {
            if (!sha.equals(sha256(apk))) return "安装包校验和不符";
        } catch (IOException e) {
            return "无法读取安装包";
        }
        PackageManager pm = ctx.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null) return "安装包无法解析";
        if (!ctx.getPackageName().equals(archive.packageName)) return "安装包不是笔记";
        long archiveCode = Build.VERSION.SDK_INT >= 28 ? archive.getLongVersionCode() : archive.versionCode;
        if (archiveCode != code || archiveCode <= apkVersionCode(ctx)) return "安装包版本不对";
        try {
            PackageInfo installed = pm.getPackageInfo(ctx.getPackageName(), flags);
            if (!sameSigner(signers(archive), signers(installed))) return "安装包签名与已安装的不一致";
        } catch (PackageManager.NameNotFoundException e) {
            return "读不到已安装的签名";
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= 28) {
            if (info.signingInfo == null) return new Signature[0];
            return info.signingInfo.hasMultipleSigners() ? info.signingInfo.getApkContentsSigners() : info.signingInfo.getSigningCertificateHistory();
        }
        return info.signatures != null ? info.signatures : new Signature[0];
    }

    /** 新包的签名里必须包含已安装应用当前的签名证书（允许新包做过密钥轮换）。 */
    private static boolean sameSigner(Signature[] archive, Signature[] installed) {
        if (archive.length == 0 || installed.length == 0) return false;
        Signature current = installed[installed.length - 1];
        for (Signature s : archive) if (s.equals(current)) return true;
        return false;
    }

    // ---------------- 工具 ----------------

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static File bundlesDir(Context ctx) {
        return new File(ctx.getFilesDir(), "bundles");
    }

    private static File bundleDir(Context ctx, String id) {
        return new File(bundlesDir(ctx), id);
    }

    @SuppressWarnings("deprecation")
    private static long apkVersionCode(Context ctx) {
        try {
            PackageInfo i = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? i.getLongVersionCode() : i.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    private JSONObject builtinInfo() {
        try (InputStream in = getContext().getAssets().open("public/build-info.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[4096];
            int n;
            while ((n = in.read(b)) != -1) out.write(b, 0, n);
            return new JSONObject(out.toString("UTF-8"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private String builtinId() {
        String id = builtinInfo().optString("id");
        return id.isEmpty() ? null : id;
    }

    private long builtinBuiltAt() {
        return builtinInfo().optLong("built_at", 0);
    }

    interface Progress {
        void on(long received, long total);
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10_000);
        c.setReadTimeout(20_000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Cache-Control", "no-cache");
        int status = c.getResponseCode();
        if (status != 200) {
            c.disconnect();
            throw new IOException("HTTP " + status);
        }
        return c;
    }

    private static byte[] fetch(String url, int max) throws IOException {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            int n;
            while ((n = in.read(b)) != -1) {
                if (out.size() + n > max) throw new IOException("响应太大");
                out.write(b, 0, n);
            }
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }

    private static void download(String url, File dest, long max, Progress progress) throws IOException {
        HttpURLConnection c = open(url);
        long total = c.getContentLengthLong();
        if (total > max) {
            c.disconnect();
            throw new IOException("文件太大");
        }
        long got = 0;
        long lastReport = 0;
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
            byte[] b = new byte[64 * 1024];
            int n;
            while ((n = in.read(b)) != -1) {
                got += n;
                if (got > max) throw new IOException("文件太大");
                out.write(b, 0, n);
                if (progress != null && got - lastReport > 256 * 1024) {
                    lastReport = got;
                    progress.on(got, total);
                }
            }
        } finally {
            c.disconnect();
        }
        if (total > 0 && got != total) throw new IOException("下载不完整");
        if (progress != null) progress.on(got, total);
    }

    private static byte[] readAll(File f, int max) throws IOException {
        if (f.length() > max) throw new IOException("文件太大");
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[4096];
            int n;
            while ((n = in.read(b)) != -1) out.write(b, 0, n);
            return out.toByteArray();
        }
    }

    private static String sha256(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] b = new byte[64 * 1024];
            int n;
            while ((n = in.read(b)) != -1) md.update(b, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte x : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", x));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
