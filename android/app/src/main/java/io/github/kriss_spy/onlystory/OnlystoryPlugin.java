package io.github.kriss_spy.onlystory;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "Onlystory")
public final class OnlystoryPlugin extends Plugin {
    // Instrumentation switches this on before recreating the app for offline playback.
    static volatile boolean offlineForTests;
    static volatile Set<String> blockedHostsForTests = Collections.emptySet();
    private final ExecutorService network = Executors.newFixedThreadPool(6);
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final AtomicInteger generation = new AtomicInteger();
    private final Map<HttpURLConnection, Integer> active = new ConcurrentHashMap<>();
    private final Object[] locks = new Object[64];
    private Map<Integer, JSONObject> originals;
    private Map<String, GitHubFile> pins;
    private JSONObject cn;
    private File saved;
    private File temp;
    private PreparedMedia media;

    @Override public void load() {
        Context context = getContext();
        saved = new File(context.getFilesDir(), "onlystory-originals");
        temp = new File(context.getCacheDir(), "onlystory-fetch");
        media = new PreparedMedia(context);
        for (int i = 0; i < locks.length; i++) locks[i] = new Object();
        disk.execute(() -> {
            removeAbandoned(saved, ".part");
            removeAbandoned(temp, ".bin");
            removeAbandoned(new File(context.getFilesDir(), "onlystory-media"), ".part");
            removeAbandoned(new File(context.getFilesDir(), "onlystory-media"), ".next");
        });
    }

    private static void removeAbandoned(File dir, String suffix) {
        long cutoff = System.currentTimeMillis() - 86400000L;
        File[] files = dir.listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.getName().endsWith(suffix) && f.lastModified() < cutoff) f.delete();
            }
        }
    }

    public static WebResourceResponse interceptMedia(Context context, WebResourceRequest request) {
        String range = request.getRequestHeaders().get("Range");
        if (range == null) range = request.getRequestHeaders().get("range");
        try {
            return new PreparedMedia(context).intercept(request.getUrl().toString(), range);
        } catch (IOException e) {
            return null;
        }
    }

    private interface Task {
        JSObject run(int epoch) throws Exception;
    }

    private void submit(ExecutorService pool, PluginCall call, Task task) {
        int epoch = generation.get();
        Runnable work = () -> {
            try {
                if (pool == network) check(epoch);
                call.resolve(task.run(epoch));
            } catch (Exception e) {
                if (pool == network && epoch != generation.get()) {
                    call.reject("Download cancelled.", "ABORTED");
                } else if (e instanceof OriginalSource.TransferFailure) {
                    call.reject(e.getMessage(), ((OriginalSource.TransferFailure) e).code, e);
                } else {
                    call.reject(e.getMessage() == null ? "Android file operation failed." : e.getMessage(), e);
                }
            }
        };
        // Capacitor may dispatch a queued WebView call after Activity teardown.
        // Catch at submission since shutdown can race an isShutdown() check.
        try {
            pool.execute(work);
        } catch (RejectedExecutionException closed) {
            call.reject("Reader closed.", "ABORTED");
        }
    }

    private void check(int epoch) throws InterruptedIOException {
        if (epoch != generation.get() || Thread.currentThread().isInterrupted()) {
            throw new InterruptedIOException("Download cancelled.");
        }
    }

    private void cancel() {
        int epoch = generation.incrementAndGet();
        for (Map.Entry<HttpURLConnection, Integer> entry : active.entrySet()) {
            if (entry.getValue() < epoch) entry.getKey().disconnect();
        }
    }

    @Override protected void handleOnDestroy() {
        cancel();
        network.shutdownNow();
        disk.shutdown();
    }

    @PluginMethod public void cancelDownloads(PluginCall call) {
        cancel();
        call.resolve();
    }

    private String asset(String name) throws IOException {
        try (InputStream input = getContext().getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = input.read(buf)) != -1) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private synchronized JSONObject snapshot() throws Exception {
        if (cn == null) cn = new JSONObject(asset("cn-snapshot.json"));
        return cn;
    }

    private synchronized GitHubFile pin(URI uri, long max) throws IOException {
        if (pins == null) {
            try (InputStream in = getContext().getAssets().open("github-pins.tsv")) {
                pins = GitHubFile.read(new InputStreamReader(in, StandardCharsets.UTF_8));
            }
        }
        GitHubFile pin = pins.get(uri.toString());
        if (pin == null || pin.bytes > max) throw new IOException("No eligible GitHub mirror.");
        return pin;
    }

    private synchronized JSONObject original(int id) throws Exception {
        if (originals == null) {
            JSONArray sources = new JSONArray(asset("sources.json"));
            Map<Integer, JSONObject> manifest = new HashMap<>();
            for (int i = 0; i < sources.length(); i++) {
                JSONObject source = sources.getJSONObject(i);
                manifest.put(source.getInt("id"), source);
            }
            originals = manifest;
        }
        JSONObject source = originals.get(id);
        if (source == null || !source.has("sha256")) throw new IOException("Unknown original file.");
        return source;
    }

    private static void mkdir(File dir) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("Cannot create download directory.");
    }

    private String filePrefix() {
        // Capacitor's same-origin file proxy streams app-private files into WebView and workers.
        return bridge.getLocalUrl() + Bridge.CAPACITOR_FILE_START;
    }

    private interface Digest {
        void update(byte[] buffer, int count);
    }

    private void copy(InputStream input, FileOutputStream out, Digest digest,
                      long max, int epoch, long deadline) throws IOException {
        byte[] buffer = new byte[65536];
        long total = 0;
        int n;
        while ((n = input.read(buffer)) != -1) {
            check(epoch);
            if (deadline != 0 && System.nanoTime() - deadline > 0) throw new IOException("Download timed out.");
            total += n;
            if (total > max) throw new OriginalSource.TooLarge();
            if (digest != null) digest.update(buffer, n);
            if (out != null) out.write(buffer, 0, n);
        }
        check(epoch);
    }

    private JSObject download(URI uri, File file, OriginalSource source, Digest digest,
                              long max, int epoch) throws Exception {
        String cnUrl = snapshot().getString("url");
        OriginalSource.RequestPolicy policy = OriginalSource.RequestPolicy.forUrl(uri, source != null);
        long deadline = policy.deadlineNanos(uri, System.nanoTime());
        for (int hop = 0; hop <= 3; hop++) {
            check(epoch);
            boolean debug = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            if (debug && (offlineForTests || blockedHostsForTests.contains(uri.getHost()))) {
                throw new IOException("Network error (" + uri.getHost() + "): Offline test. Network disabled.");
            }
            if (source != null) source.checkHost(uri);
            HttpURLConnection http = (HttpURLConnection) uri.toURL().openConnection();
            active.put(http, epoch);
            int status = 0;
            try {
                check(epoch);
                http.setInstanceFollowRedirects(false);
                http.setUseCaches(false);
                http.setConnectTimeout(policy.connectMs);
                http.setReadTimeout(policy.idleMs);
                status = http.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    if (policy == OriginalSource.RequestPolicy.GITHUB || policy == OriginalSource.RequestPolicy.MIRROR)
                        throw new IOException("Unexpected GitHub redirect.");
                    String target = http.getHeaderField("Location");
                    if (target == null) throw new IOException("Missing upstream redirect location.");
                    uri = OriginalSource.redirect(uri, target, cnUrl);
                    continue;
                }
                if (status != 200) throw new IOException("Upstream source returned HTTP " + status);
                long length = http.getContentLengthLong();
                if (length > max) throw new OriginalSource.TooLarge();
                try (InputStream in = http.getInputStream(); FileOutputStream out = new FileOutputStream(file)) {
                    copy(in, out, digest, max, epoch, deadline);
                }
                if (file.length() == 0 || (length >= 0 && file.length() != length))
                    throw new EOFException("Incomplete upstream response.");
                // Capture the serving host for network field tests, never the request path or query.
                if (debug) Log.d("OnlystorySource", uri.getHost() + " received " + file.length() + " bytes");
                String type = http.getContentType();
                return new JSObject().put("status", status)
                    .put("contentType", type == null ? "application/octet-stream" : type);
            } catch (IOException e) {
                check(epoch);
                String message = e.getMessage();
                if (message != null && (message.contains("ENOSPC") || message.contains("EACCES") ||
                    message.contains("EROFS"))) throw e;
                throw new OriginalSource.TransferFailure(uri, status, e);
            } finally {
                active.remove(http);
                http.disconnect();
            }
        }
        throw new IOException("Too many redirects from " + uri.getHost() + ".");
    }

    @PluginMethod public void fetchAllowlisted(PluginCall call) {
        submit(network, call, epoch -> {
            URI uri = OriginalSource.allowed(call.getString("url", ""), snapshot().getString("url"));
            long max = OriginalSource.size(call.getData(), "maxBytes", 64L << 20);
            mkdir(temp);
            String token = UUID.randomUUID().toString();
            File file = new File(temp, token + ".bin");
            try {
                if (!call.getBoolean("mirror", false))
                    return download(uri, file, null, null, max, epoch)
                        .put("url", filePrefix() + file.getAbsolutePath()).put("token", token);
                GitHubFile pin = pin(uri, max);
                JSObject result = fetchMirror(pin, file, epoch);
                if (pin.version != null) result.put("pinnedVersion", pin.version);
                return result.put("token", token);
            } catch (Exception e) {
                file.delete();
                throw e;
            }
        });
    }

    private JSObject fetchMirror(GitHubFile pin, File file, int epoch) throws Exception {
        String key = pin.storyKey();
        File cached = key == null ? null : new File(saved, "github-" + key + ".bin");
        if (cached != null && cached.isFile() && cached.length() == pin.bytes) {
            try (InputStream in = new FileInputStream(cached)) {
                GitHubFile.Check digest = pin.new Check();
                copy(in, null, digest::update, pin.bytes, epoch, 0);
                digest.verify();
                return new JSObject().put("status", 200).put("contentType", "application/octet-stream")
                    .put("url", filePrefix() + cached.getAbsolutePath());
            } catch (IOException e) {
                check(epoch);
                // A corrupt or concurrently cleared original can be fetched again.
            }
        }
        JSObject result = pin.fallback(candidate -> {
            GitHubFile.Check digest = pin.new Check();
            JSObject response = download(candidate, file, null, digest::update, pin.bytes, epoch);
            digest.verify();
            return response;
        });
        check(epoch);
        // Release removes only the temporary token. A failed optional cache
        // write must not make a fully verified transfer unusable.
        if (cached != null && (saved.isDirectory() || saved.mkdirs()) && file.renameTo(cached))
            return result.put("url", filePrefix() + cached.getAbsolutePath());
        return result.put("url", filePrefix() + file.getAbsolutePath());
    }

    @PluginMethod public void release(PluginCall call) {
        submit(disk, call, ignored -> {
            UUID id = UUID.fromString(call.getString("token", ""));
            new File(temp, id + ".bin").delete();
            return new JSObject();
        });
    }

    private JSObject prepared(File file, OriginalSource.Check digest) throws IOException {
        return new JSObject().put("kind", "url").put("url", filePrefix() + file.getAbsolutePath())
            .put("bytes", file.length()).put("verified", true).put("sha256", digest.verify())
            .put("crc", digest.crcValue());
    }

    private JSObject prepare(JSONObject spec, int epoch, boolean packaged) throws Exception {
        OriginalSource source = new OriginalSource(spec, snapshot());
        File file = new File(saved, source.key + ".bin");
        synchronized (locks[source.key.hashCode() & (locks.length - 1)]) {
            check(epoch);
            mkdir(saved);
            if (file.isFile() && file.length() == source.bytes) {
                OriginalSource.Check digest = source.new Check();
                try (InputStream in = new FileInputStream(file)) {
                    copy(in, null, digest::update, source.bytes, epoch, 0);
                    return prepared(file, digest);
                } catch (IOException e) {
                    check(epoch);
                    file.delete();
                }
            }
            File partial = File.createTempFile(source.key, ".part", saved);
            try {
                GitHubFile.Attempt<JSObject> attempt = candidate -> {
                    OriginalSource.Check digest = source.new Check();
                    download(candidate, partial, source, digest::update, source.bytes, epoch);
                    return prepared(partial, digest);
                };
                JSObject result;
                try {
                    result = attempt.get(source.uri);
                } catch (IOException e) {
                    check(epoch);
                    GitHubFile github = packaged ? GitHubFile.original(source.uri, source.bytes) : null;
                    if (github == null) throw e;
                    result = github.fallback(attempt);
                }
                check(epoch);
                if (!partial.renameTo(file)) throw new IOException("Cannot store verified original.");
                return result.put("url", filePrefix() + file.getAbsolutePath());
            } finally {
                partial.delete();
            }
        }
    }

    @PluginMethod public void prepareOriginal(PluginCall call) {
        submit(network, call, epoch -> prepare(original(call.getInt("id", -1)), epoch, true));
    }

    @PluginMethod public void prepareCatalogAsset(PluginCall call) {
        submit(network, call, epoch -> prepare(call.getData(), epoch, false));
    }

    private JSObject storage(boolean clear) throws IOException {
        long bytes = 0;
        File[] files = saved.listFiles();
        if (files != null) {
            for (File file : files) {
                if (!file.getName().endsWith(".bin")) continue;
                if (clear && !file.delete() && file.exists()) throw new IOException("Could not delete original.");
                bytes += file.length();
            }
        }
        return new JSObject().put("bytes", bytes);
    }

    @PluginMethod public void storage(PluginCall call) {
        submit(disk, call, ignored -> storage(false));
    }

    @PluginMethod public void clearOriginals(PluginCall call) {
        cancel();
        submit(disk, call, ignored -> storage(true));
    }

    @PluginMethod public void putMedia(PluginCall call) {
        submit(disk, call, ignored -> {
            media.put(call);
            return new JSObject();
        });
    }

    @PluginMethod public void getMedia(PluginCall call) {
        submit(disk, call, ignored -> media.get(call, filePrefix()));
    }

    @PluginMethod public void removeMedia(PluginCall call) {
        submit(disk, call, ignored -> {
            media.remove(call);
            return new JSObject();
        });
    }

    @PluginMethod public void listMedia(PluginCall call) {
        submit(disk, call, ignored -> media.list());
    }
}
