package cn.niuwancheng.note;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "TransferDocument")
public class TransferDocumentPlugin extends Plugin {
    private OutputStream output;
    private Uri destination;

    @PluginMethod
    public void create(PluginCall call) {
        if (output != null) {
            call.reject("busy");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "download"));
        startActivityForResult(call, intent, "selected");
    }

    @ActivityCallback
    private synchronized void selected(PluginCall call, ActivityResult result) {
        Intent intent = result.getData();
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || intent == null || intent.getData() == null) {
            call.reject("cancelled");
            return;
        }
        destination = intent.getData();
        try {
            OutputStream stream = getContext().getContentResolver().openOutputStream(destination, "wt");
            if (stream == null) throw new IOException();
            output = new BufferedOutputStream(stream);
            call.resolve();
        } catch (Exception e) {
            destination = null;
            call.reject("open_failed");
        }
    }

    @PluginMethod
    public synchronized void write(PluginCall call) {
        try {
            if (output == null) throw new IOException();
            output.write(Base64.decode(call.getString("data", ""), Base64.NO_WRAP));
            call.resolve();
        } catch (Exception e) {
            call.reject("write_failed");
        }
    }

    @PluginMethod
    public synchronized void finish(PluginCall call) {
        if (closeDocument(call.getBoolean("success", false))) call.resolve();
        else call.reject("close_failed");
    }

    private synchronized boolean closeDocument(boolean success) {
        try {
            if (output != null) output.close();
        } catch (IOException e) {
            success = false;
        }
        if (!success && destination != null) {
            try {
                android.provider.DocumentsContract.deleteDocument(getContext().getContentResolver(), destination);
            } catch (Exception ignored) { }
        }
        output = null;
        destination = null;
        return success;
    }

    @Override
    protected void handleOnDestroy() {
        closeDocument(false);
    }
}
