package io.github.kriss_spy.onlystory;

import android.util.Base64;
import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;
import com.arthenica.ffmpegkit.SessionState;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.util.UUID;

// A single job bounds codec memory. The WebView supplies only bytes, never
// filesystem paths, URLs, FFmpeg arguments or playlist files.
@CapacitorPlugin(name = "OnlystoryMedia")
public final class OnlystoryMediaPlugin extends Plugin {
    private static final int CHUNK = 192 * 1024;
    private MediaJob active;
    private FFmpegSession session;
    private JSONArray recipes;
    private JSONArray pinned;

    private JSONArray recipe(String kind, String output) throws IOException, JSONException {
        if (kind.equals("hca") || kind.equals("adx")) return null;
        if (kind.equals("video") && (output.startsWith("/private/ba-live/") ||
                output.startsWith("/private/ba-gl/"))) return null;
        if (recipes == null) {
            try (InputStreamReader reader = new InputStreamReader(
                    getContext().getAssets().open("native-transforms.json"), StandardCharsets.UTF_8)) {
                StringBuilder text = new StringBuilder();
                char[] chunk = new char[4096];
                int count;
                while ((count = reader.read(chunk)) != -1) text.append(chunk, 0, count);
                recipes = new JSONArray(text.toString());
            }
        }
        for (int i = 0; i < recipes.length(); i++) {
            JSONObject candidate = recipes.getJSONObject(i);
            if (output.equals(candidate.getString("id")) && kind.equals(candidate.getString("kind")))
                return candidate.getJSONArray("inputs");
        }
        throw new IOException("Unknown Android media recipe.");
    }

    private void verifyRecipe() throws IOException, JSONException {
        if (pinned == null) return;
        if (pinned.length() != active.inputs.length) throw new IOException("Invalid media input count.");
        byte[] buffer = new byte[65536];
        for (int i = 0; i < pinned.length(); i++) {
            JSONObject expected = pinned.getJSONObject(i);
            MessageDigest hash = OriginalSource.digest("SHA-256");
            try (FileInputStream input = new FileInputStream(active.inputs[i])) {
                int n;
                while ((n = input.read(buffer)) != -1) hash.update(buffer, 0, n);
            }
            if (active.inputs[i].length() != expected.getLong("bytes") ||
                    !OriginalSource.hex(hash.digest()).equals(expected.getString("sha256")))
                throw new IOException("Media conversion input checksum mismatch.");
        }
    }

    @PluginMethod
    public synchronized void begin(PluginCall call) {
        if (active != null) {
            call.reject("A media conversion is already running.");
            return;
        }
        try {
            pinned = recipe(call.getString("kind", ""), call.getString("output", ""));
            File dir = new File(getContext().getCacheDir(), "onlystory-media-" + UUID.randomUUID());
            active = new MediaJob(dir, call.getString("kind", ""), call.getInt("count", 0),
                    call.getBoolean("visualOnly", false));
            call.resolve(new JSObject().put("token", dir.getName()));
        } catch (IOException | JSONException e) {
            call.reject(e.getMessage());
        }
    }

    private boolean matches(PluginCall call) {
        return active != null && active.dir.getName().equals(call.getString("token"));
    }

    @PluginMethod
    public synchronized void append(PluginCall call) {
        String data = call.getString("data", "");
        int index = call.getInt("index", -1);
        if (!matches(call) || session != null || index < 0 || index >= active.inputs.length ||
                data.isEmpty() || data.length() > CHUNK * 4 / 3) {
            call.reject("Invalid media chunk.");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
            if (active.size + bytes.length > active.limit) throw new IOException("Media exceeds size limit.");
            try (FileOutputStream out = new FileOutputStream(active.inputs[index], true)) {
                out.write(bytes);
            }
            active.size += bytes.length;
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            call.reject("Cannot write media chunk.", e);
        }
    }

    @PluginMethod
    public synchronized void convert(PluginCall call) {
        if (!matches(call) || session != null) {
            call.reject("Invalid media session.");
            return;
        }
        try {
            verifyRecipe();
            MediaJob job = active;
            session = FFmpegKit.executeWithArgumentsAsync(job.arguments(), result -> {
                synchronized (OnlystoryMediaPlugin.this) {
                    if (active != job) {
                        job.delete();
                        call.reject("Media conversion cancelled.");
                        return;
                    }
                    long size = job.output.length();
                    if (!ReturnCode.isSuccess(result.getReturnCode()) || size == 0 || size >= MediaJob.MAX_OUTPUT) {
                        call.reject("Android media conversion failed for " + job.kind + ".");
                        return;
                    }
                    String url = bridge.getLocalUrl() + Bridge.CAPACITOR_FILE_START + job.output.getAbsolutePath();
                    call.resolve(new JSObject().put("url", url).put("bytes", size));
                }
            });
        } catch (IOException | JSONException | RuntimeException | LinkageError e) {
            call.reject("Cannot start Android media conversion: " + e.getMessage());
        }
    }

    private void clear() {
        if (active == null) return;
        if (session != null && (session.getState() == SessionState.CREATED || session.getState() == SessionState.RUNNING)) {
            FFmpegKit.cancel(session.getSessionId());
        } else {
            active.delete();
        }
        active = null;
        session = null;
    }

    @PluginMethod
    public synchronized void close(PluginCall call) {
        if (matches(call)) clear();
        call.resolve();
    }

    @Override
    protected synchronized void handleOnDestroy() {
        clear();
    }
}
