package io.github.kriss_spy.onlystory;

import android.content.Context;
import android.util.Base64;
import android.webkit.WebResourceResponse;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;

/** App-private prepared library. Only a completed write publishes a new mapping. */
final class PreparedMedia {
    private static final Pattern RANGE = Pattern.compile("bytes=([0-9]*)-([0-9]*)");
    private static final Object LOCK = new Object();
    private final File dir;

    PreparedMedia(Context context) {
        dir = new File(context.getFilesDir(), "onlystory-media");
    }

    private File metadata(String key) {
        return new File(dir, OriginalSource.key(key) + ".meta");
    }

    private static class Entry {
        String key;
        String type;
        File body;
    }

    private Entry read(File file) throws IOException {
        if (!file.isFile()) return null;
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
            Entry entry = new Entry();
            entry.key = in.readUTF();
            entry.type = in.readUTF();
            entry.body = new File(dir, UUID.fromString(in.readUTF()) + ".bin");
            return entry.body.isFile() ? entry : null;
        }
    }

    private static String key(PluginCall call) throws IOException {
        String key = call.getString("key", "");
        if (key.isEmpty() || key.length() > 8192) throw new IOException("Invalid media key.");
        return key;
    }

    void put(PluginCall call) throws IOException {
        String key = key(call);
        String data = call.getString("base64", "");
        if (data.length() > 2 << 20) throw new IOException("Media chunk too large.");
        String type = call.getString("contentType", "application/octet-stream");
        if (type.isEmpty()) type = "application/octet-stream";
        if (type.length() > 256 || type.contains("\r") || type.contains("\n")) {
            throw new IOException("Invalid media type.");
        }
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create media directory.");
        File meta = metadata(key);
        File partial = new File(dir, meta.getName() + ".part");
        boolean append = call.getBoolean("append", false);
        if (append && !partial.isFile()) throw new IOException("Missing first media chunk.");
        File next = new File(dir, meta.getName() + ".next");
        try {
            byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
            try (FileOutputStream out = new FileOutputStream(partial, append)) {
                out.write(bytes);
            }
            if (call.getBoolean("complete", false)) publish(key, type, meta, partial, next);
        } catch (IOException | RuntimeException e) {
            partial.delete();
            next.delete();
            throw e;
        }
    }

    private void publish(String key, String type, File meta, File partial, File next) throws IOException {
        String id = UUID.randomUUID().toString();
        File body = new File(dir, id + ".bin");
        try (DataOutputStream out = new DataOutputStream(new FileOutputStream(next))) {
            out.writeUTF(key);
            out.writeUTF(type);
            out.writeUTF(id);
        }
        synchronized (LOCK) {
            Entry old = read(meta);
            if (!partial.renameTo(body)) throw new IOException("Cannot store media.");
            if (!next.renameTo(meta)) {
                body.delete();
                throw new IOException("Cannot publish media.");
            }
            if (old != null) old.body.delete();
        }
    }

    JSObject get(PluginCall call, String prefix) throws IOException {
        synchronized (LOCK) {
            Entry e = read(metadata(key(call)));
            if (e == null) return new JSObject();
            return new JSObject().put("url", prefix + e.body.getAbsolutePath())
                .put("contentType", e.type).put("bytes", e.body.length());
        }
    }

    void remove(PluginCall call) throws IOException {
        File meta = metadata(key(call));
        synchronized (LOCK) {
            Entry e = read(meta);
            new File(dir, meta.getName() + ".part").delete();
            if (meta.exists() && !meta.delete()) throw new IOException("Cannot remove media.");
            if (e != null) e.body.delete();
        }
    }

    JSObject list() throws IOException {
        JSONArray keys = new JSONArray();
        JSObject sizes = new JSObject();
        File[] files = dir.listFiles((d, name) -> name.endsWith(".meta"));
        if (files != null) {
            for (File file : files) {
                Entry e = read(file);
                if (e != null) {
                    keys.put(e.key);
                    sizes.put(e.key, e.body.length());
                }
            }
        }
        return new JSObject().put("keys", keys).put("sizes", sizes);
    }

    WebResourceResponse intercept(String key, String range) throws IOException {
        synchronized (LOCK) {
            Entry entry = read(metadata(key));
            if (entry == null) return null;
            long total = entry.body.length();
            long start = 0;
            long end = total - 1;
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Content-Security-Policy", "default-src 'none'; sandbox");
            Matcher match = RANGE.matcher(range == null ? "" : range);
            boolean partial = match.matches();
            if (partial) {
                try {
                    if (match.group(1).isEmpty()) {
                        start = Math.max(0, total - Long.parseLong(match.group(2)));
                    } else {
                        start = Long.parseLong(match.group(1));
                        if (!match.group(2).isEmpty()) end = Math.min(end, Long.parseLong(match.group(2)));
                    }
                } catch (NumberFormatException e) {
                    start = total;
                }
                if (start > end) {
                    headers.put("Content-Range", "bytes */" + total);
                    return new WebResourceResponse(entry.type, null, 416, "Range Not Satisfiable",
                        headers, new ByteArrayInputStream(new byte[0]));
                }
                headers.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
            }
            // WebView computes Content-Length from available() and the request
            // range, then calls skip(start) itself. Give it a stream starting
            // at zero, bounded at the requested end so reads stop there.
            FileInputStream file = new FileInputStream(entry.body);
            try {
                return new WebResourceResponse(entry.type.split(";", 2)[0], null, partial ? 206 : 200,
                    partial ? "Partial Content" : "OK", headers, partial ? new Slice(file, end + 1) : file);
            } catch (RuntimeException e) {
                file.close();
                throw e;
            }
        }
    }

    private static final class Slice extends FilterInputStream {
        private long left;
        Slice(InputStream file, long length) {
            super(file);
            left = length;
        }
        @Override public long skip(long count) throws IOException {
            if (count <= 0 || left == 0) return 0;
            long skipped = in.skip(Math.min(count, left));
            left -= skipped;
            return skipped;
        }
        @Override public int read() throws IOException {
            if (left == 0) return -1;
            int b = in.read();
            if (b >= 0) left--;
            return b;
        }
        @Override public int read(byte[] data, int off, int len) throws IOException {
            if (len == 0) return 0;
            if (left == 0) return -1;
            int n = in.read(data, off, (int) Math.min(len, left));
            if (n > 0) left -= n;
            return n;
        }
        @Override public int available() throws IOException {
            return (int) Math.min(left, in.available());
        }
    }
}
