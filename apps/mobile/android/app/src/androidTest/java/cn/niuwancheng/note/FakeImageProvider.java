package cn.niuwancheng.note;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.OutputStream;

/**
 * 仅用于仪器测试：content://cn.niuwancheng.note.test.fakeimages/&lt;字节数&gt;/&lt;文件名&gt;
 * 返回指定大小的「PNG」（PNG 文件头 + 填充字节），模拟其他 app 通过 EXTRA_STREAM 分享的图片。
 */
public class FakeImageProvider extends ContentProvider {

    static final String AUTHORITY = "cn.niuwancheng.note.test.fakeimages";

    static Uri uri(long bytes, String name) {
        return Uri.parse("content://" + AUTHORITY + "/" + bytes + "/" + name);
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public String getType(Uri uri) {
        return "image/png";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        MatrixCursor c = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
        c.addRow(new Object[] { uri.getLastPathSegment(), Long.parseLong(uri.getPathSegments().get(0)) });
        return c;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        final long size = Long.parseLong(uri.getPathSegments().get(0));
        try {
            ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            final ParcelFileDescriptor writeEnd = pipe[1];
            new Thread(() -> {
                try (OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(writeEnd)) {
                    byte[] header = { (byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n' };
                    out.write(header);
                    byte[] buf = new byte[64 * 1024];
                    long left = size - header.length;
                    while (left > 0) {
                        int n = (int) Math.min(buf.length, left);
                        out.write(buf, 0, n);
                        left -= n;
                    }
                } catch (IOException ignored) {
                    // 读取方提前关闭（例如超过 10MB 被截断）时会走到这里
                }
            }).start();
            return pipe[0];
        } catch (IOException e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
