package io.github.kriss_spy.onlystory;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.Reader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;

/** Only APK-owned repository, revision and path triples may reach a mirror. */
final class GitHubFile {
    static final String RAW = "raw.githubusercontent.com";
    private static final long JSDELIVR_LIMIT = 20_000_000;
    private final String repo;
    private final String commit;
    private final String path;
    final long bytes;
    final String version;
    private final String blob;

    private GitHubFile(String repo, String commit, String path, long bytes, String blob, String version) {
        this.bytes = bytes;
        this.blob = blob;
        this.version = version;
        this.repo = repo;
        this.commit = commit;
        this.path = path;
    }

    // Read the generated allowlist once, lazily on the first fallback. Keys are
    // exact, encoded direct URLs. Query strings and user-entered refs never match.
    static Map<String, GitHubFile> read(Reader input) throws IOException {
        Map<String, GitHubFile> files = new HashMap<>();
        BufferedReader lines = new BufferedReader(input);
        String repo = null, commit = null, version = null;
        String line;
        while ((line = lines.readLine()) != null) {
            String[] entry = line.split("\t");
            if (entry[0].equals("@")) {
                repo = entry[1];
                commit = entry[2];
                version = entry.length == 4 ? entry[3] : null;
            } else {
                String path = entry[2];
                files.put("https://" + RAW + "/" + repo + "/main/" + path,
                    new GitHubFile(repo, commit, path, Long.parseLong(entry[1]), entry[0], version));
            }
        }
        return files;
    }

    // Only called for packaged originals from sources.json. Each attempt is
    // verified with the original's full SHA-256 before the file is published.
    static GitHubFile original(URI uri, long bytes) {
        if (!RAW.equals(uri.getHost()) || uri.getRawQuery() != null || uri.getFragment() != null) return null;
        String[] parts = uri.getRawPath().split("/", 5);
        if (parts.length != 5 || !parts[1].equals("ba-archive") || !parts[2].equals("blue-archive")
            || !parts[3].matches("[0-9a-f]{40}") || !parts[4].endsWith(".json")) return null;
        return new GitHubFile("ba-archive/blue-archive", parts[3], parts[4], bytes, null, null);
    }

    // Live catalog sync must actually check the server. The GFL1 manifests
    // already persist as parsed indices, so retain only story inputs here.
    String storyKey() {
        return path.startsWith("asset/avgtxt/") || path.equals("character2ds.json") ? blob : null;
    }

    interface Attempt<T> {
        T get(URI uri) throws Exception;
    }

    <T> T fallback(Attempt<T> attempt) throws Exception {
        URI proxy = URI.create("https://gh-proxy.com/https://" + RAW + "/" + repo + "/" + commit + "/" + path);
        try {
            return attempt.get(proxy);
        } catch (IOException failure) {
            if (bytes > JSDELIVR_LIMIT) throw failure;
            return attempt.get(URI.create("https://cdn.jsdelivr.net/gh/" + repo + "@" + commit + "/" + path));
        }
    }

    // Git hashes the header as well as the bytes. Compute this while streaming,
    // including for the large GFL1 resource manifests.
    final class Check {
        private final MessageDigest digest = OriginalSource.digest("SHA-1");
        private long received;

        Check() {
            digest.update(("blob " + bytes + "\0").getBytes(StandardCharsets.US_ASCII));
        }

        void update(byte[] buf, int count) {
            received += count;
            digest.update(buf, 0, count);
        }

        void verify() throws IOException {
            if (received != bytes || !OriginalSource.hex(digest.digest()).equals(blob))
                throw new IOException("GitHub mirror returned an incomplete or outdated file.");
        }
    }
}
