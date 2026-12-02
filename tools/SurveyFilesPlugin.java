package com.mzarzoura.masah;

import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import android.app.Activity;
import android.speech.RecognizerIntent;
import java.util.ArrayList;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

@CapacitorPlugin(name = "SurveyFiles")
public class SurveyFilesPlugin extends Plugin {
    private Uri pending;

    @Override
    public void load() { take(getActivity().getIntent()); }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (take(intent)) notifyListeners("fileOpened", new JSObject(), true);
    }

    private boolean take(Intent i) {
        if (i == null) return false;
        String a = i.getAction(); Uri u = null;
        if (Intent.ACTION_VIEW.equals(a)) u = i.getData();
        else if (Intent.ACTION_SEND.equals(a)) u = i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (u == null) return false;
        pending = u;
        i.setAction(Intent.ACTION_MAIN);
        return true;
    }

    private String nameOf(Uri u) {
        String n = null;
        try (Cursor c = getContext().getContentResolver().query(u, null, null, null, null)) {
            if (c != null && c.moveToFirst()) { int k = c.getColumnIndex(OpenableColumns.DISPLAY_NAME); if (k >= 0) n = c.getString(k); }
        } catch (Exception ignored) {}
        if (n == null) n = u.getLastPathSegment();
        return n == null ? "file" : n;
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        final Uri u = pending; pending = null;
        if (u == null) { JSObject r = new JSObject(); r.put("has", false); call.resolve(r); return; }
        new Thread(() -> {
            try (InputStream in = getContext().getContentResolver().openInputStream(u)) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[65536]; int k;
                while ((k = in.read(buf)) > 0) bo.write(buf, 0, k);
                JSObject r = new JSObject();
                r.put("has", true); r.put("name", nameOf(u));
                r.put("data", Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP));
                call.resolve(r);
            } catch (Exception e) { call.reject("read failed: " + e.getMessage()); }
        }).start();
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = call.getString("name", "file.txt");
        String mime = call.getString("mime", "application/octet-stream");
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        try {
            String path;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Masah");
                Uri uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                try (OutputStream o = getContext().getContentResolver().openOutputStream(uri)) { o.write(data); }
                path = "Download/Masah/" + name;
            } else {
                File d = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                File f = new File(d, name);
                try (FileOutputStream o = new FileOutputStream(f)) { o.write(data); }
                path = f.getAbsolutePath();
            }
            JSObject r = new JSObject(); r.put("path", path); call.resolve(r);
        } catch (Exception e) { call.reject("save failed: " + e.getMessage()); }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String name = call.getString("name", "file.txt");
        String mime = call.getString("mime", "application/octet-stream");
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        try {
            File dir = new File(getContext().getCacheDir(), "share"); dir.mkdirs();
            File f = new File(dir, name);
            try (FileOutputStream o = new FileOutputStream(f)) { o.write(data); }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            Intent s = new Intent(Intent.ACTION_SEND);
            s.setType(mime); s.putExtra(Intent.EXTRA_STREAM, uri);
            s.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent ch = Intent.createChooser(s, name);
            ch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(ch);
            call.resolve();
        } catch (Exception e) { call.reject("share failed: " + e.getMessage()); }
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        final String url = call.getString("url");
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(s);
            JSObject r = new JSObject(); r.put("needPermission", true); call.resolve(r); return;
        }
        new Thread(() -> {
            try {
                File f = new File(getContext().getCacheDir(), "update.apk");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                int code = c.getResponseCode(); int hops = 0;
                while ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308) && hops++ < 5) {
                    String loc = c.getHeaderField("Location"); c.disconnect();
                    c = (HttpURLConnection) new URL(loc).openConnection(); code = c.getResponseCode();
                }
                long total = c.getContentLengthLong(); long got = 0; int last = -1;
                try (InputStream in = c.getInputStream(); FileOutputStream o = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536]; int k;
                    while ((k = in.read(buf)) > 0) {
                        o.write(buf, 0, k); got += k;
                        if (total > 0) { int p = (int) (got * 100 / total); if (p / 10 != last / 10) { last = p; JSObject e = new JSObject(); e.put("p", p); notifyListeners("apkProgress", e); } }
                    }
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(i);
                call.resolve();
            } catch (Exception e) { call.reject("download failed: " + e.getMessage()); }
        }).start();
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            JSObject r = new JSObject(); r.put("ok", true); call.resolve(r);
        });
    }

    // إدخال صوتي: شاشة جوجل للتعرف على الكلام (مش محتاج إذن مايك للتطبيق)
    @PluginMethod
    public void listen(PluginCall call) {
        try {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            String lang = call.getString("lang", "ar-EG");
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            // وقت صمت أطول عشان ما يقفلش في نص الكلام
            i.putExtra("android.speech.extra.SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS", 6000L);
            i.putExtra("android.speech.extra.SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS", 5000L);
            i.putExtra("android.speech.extra.SPEECH_INPUT_MINIMUM_LENGTH_MILLIS", 15000L);
            String prompt = call.getString("prompt", null);
            if (prompt != null) i.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
            startActivityForResult(call, i, "speechResult");
        } catch (Exception e) { call.reject("no speech: " + e.getMessage()); }
    }

    @ActivityCallback
    private void speechResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> m = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (m != null) for (String t : m) arr.put(t);
        }
        r.put("matches", arr);
        call.resolve(r);
    }
}
