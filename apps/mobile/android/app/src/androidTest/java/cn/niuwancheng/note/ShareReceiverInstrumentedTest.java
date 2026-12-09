package cn.niuwancheng.note;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.util.ArrayList;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * 通过真实的 ACTION_SEND / ACTION_SEND_MULTIPLE intent 启动 MainActivity，检查 ShareReceiver 复制到缓存的结果。
 * Web 侧收到的内容另看 logcat（标签 ShareReceiver 与 Capacitor/Console）。
 * 运行：cd android && ./gradlew connectedDebugAndroidTest
 */
@RunWith(AndroidJUnit4.class)
public class ShareReceiverInstrumentedTest {

    private Context app;
    private File sharedDir;

    @Before
    public void setUp() {
        app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        sharedDir = new File(app.getCacheDir(), "shared");
        File[] old = sharedDir.listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    @Test
    public void sendMultiple_limitsCountAndSize() {
        ArrayList<Uri> uris = new ArrayList<>();
        uris.add(FakeImageProvider.uri(2048, "first.png"));
        uris.add(FakeImageProvider.uri(21L * 1024 * 1024, "too-big.png")); // 超过 20MB，应被丢弃
        for (int i = 2; i <= 12; i++) uris.add(FakeImageProvider.uri(1024 + i, "img-" + i + ".png"));

        Intent intent = new Intent(Intent.ACTION_SEND_MULTIPLE)
            .setClassName(app, MainActivity.class.getName())
            .setType("image/png")
            .putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            .putExtra(Intent.EXTRA_TEXT, "多图测试")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        app.startActivity(intent);

        File[] files = waitForFiles(9, 15000);
        assertEquals("最多 9 张", 9, files.length);
        for (File f : files) {
            assertTrue("单个不超过 20MB", f.length() <= 20L * 1024 * 1024);
            assertTrue("内容非空", f.length() > 1000);
        }
    }

    @Test
    public void sendSingleImage_copiesToCache() {
        Intent intent = new Intent(Intent.ACTION_SEND)
            .setClassName(app, MainActivity.class.getName())
            .setType("image/png")
            .putExtra(Intent.EXTRA_STREAM, FakeImageProvider.uri(4096, "single.png"))
            .putExtra(Intent.EXTRA_SUBJECT, "单图测试")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        app.startActivity(intent);

        File[] files = waitForFiles(1, 10000);
        assertEquals(1, files.length);
        assertEquals(4096, files[0].length());
        assertTrue(files[0].getName().endsWith(".png"));
    }

    private File[] waitForFiles(int expected, long timeoutMs) {
        long end = SystemClock.uptimeMillis() + timeoutMs;
        File[] files = new File[0];
        while (SystemClock.uptimeMillis() < end) {
            File[] now = sharedDir.listFiles();
            files = now == null ? new File[0] : now;
            if (files.length >= expected) {
                SystemClock.sleep(1500); // 再等一会儿，确认不会多出文件
                File[] again = sharedDir.listFiles();
                return again == null ? new File[0] : again;
            }
            SystemClock.sleep(200);
        }
        return files;
    }
}
