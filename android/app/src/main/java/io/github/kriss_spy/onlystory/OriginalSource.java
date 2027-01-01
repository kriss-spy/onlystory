package io.github.kriss_spy.onlystory;

import java.io.EOFException;
import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.zip.CRC32;
import org.json.JSONException;
import org.json.JSONObject;

/** Keep the network and checksum policy aligned with desktop/source-downloader.cjs. */
final class OriginalSource {
    static final long MAX_BYTES = 512L << 20;
    private static final String BA_GL = "ba.dn.nexoncdn.co.kr";
    private static final String GFL_US = "gfus-cdn.sunborngame.com";
    private static final String GFL_CN = "gf-cn.cdn.sunborngame.com";
    private static final Set<String> HOSTS = new HashSet<>(Arrays.asList(
        "storage.sekai.best", "raw.githubusercontent.com", "prod-clientpatch.bluearchiveyostar.com",
        "yostar-serverinfo.bluearchiveyostar.com", "prod-noticeindex.bluearchiveyostar.com",
        "ba.pokeguy.dev", "ba.zmkimu.com", BA_GL, "yuuka.cdn.diyigemt.com",
        "nxm-eu-bagl.nexon.com", "nxm-us-bagl.nexon.com", "nxm-kr-bagl.nexon.com",
        "nxm-tw-bagl.nexon.com", "pub-api.bluearchive.jp", GFL_US, GFL_CN
    ));
    private static final Pattern BAD_PATH = Pattern.compile("(?i)%2e|%2f|%5c|%00|(?:^|/)\\.{1,2}(?:/|$)");

    static URI allowed(String value, String cnUrl) throws IOException {
        try {
            URI uri = new URI(value);
            String host = uri.getHost();
            if (!"https".equals(uri.getScheme()) || host == null || uri.getRawUserInfo() != null
                || !(uri.getPort() == -1 || uri.getPort() == 443)
                || BAD_PATH.matcher(uri.getRawPath()).find()
                || (!HOSTS.contains(host) && !value.equals(cnUrl))) {
                throw new IOException("Upstream URL is not allowlisted.");
            }
            if (host.equals("raw.githubusercontent.com") &&
                !uri.getPath().matches("/(?:Sekai-World|ba-archive|gf-data-tools)/.*")) {
                throw new IOException("GitHub repository is not allowlisted.");
            }
            if ((host.equals("prod-noticeindex.bluearchiveyostar.com") &&
                 !value.equals("https://prod-noticeindex.bluearchiveyostar.com/prod/index.json"))
                || (host.equals("ba.pokeguy.dev") && !value.matches(
                    "https://ba\\.pokeguy\\.dev/com\\.YostarJP\\.BlueArchive/(version\\.txt|[0-9]+\\.[0-9]+\\.[0-9]+/GameMainConfig\\.json)"))
                || (host.equals("ba.zmkimu.com") && !value.matches("https://ba\\.zmkimu\\.com/(jp|gl)"))) {
                throw new IOException("Unsupported Blue Archive metadata URL.");
            }
            return uri;
        } catch (URISyntaxException e) {
            throw new IOException("Malformed upstream URL.", e);
        }
    }

    static URI redirect(URI from, String target, String cnUrl) throws IOException {
        URI next;
        try {
            URI location = new URI(target);
            if (location.getRawPath() == null || BAD_PATH.matcher(location.getRawPath()).find()) {
                throw new IOException("Invalid upstream redirect path.");
            }
            next = allowed(from.resolve(location).toString(), cnUrl);
        } catch (URISyntaxException e) {
            throw new IOException("Malformed upstream redirect.", e);
        }
        if (from.toString().equals(cnUrl) || next.toString().equals(cnUrl) ||
            (!from.getHost().equals(next.getHost()) && (mirror(from) || mirror(next)))) {
            throw new IOException("Unexpected Blue Archive redirect.");
        }
        return next;
    }

    private static boolean mirror(URI uri) {
        return uri.getHost().equals("ba.pokeguy.dev") || uri.getHost().equals("ba.zmkimu.com");
    }

    static final class TooLarge extends IOException {
        TooLarge() {
            super("Upstream response exceeds maximum allowed size.");
        }
    }

    // Report temporary failures at the HTTP boundary. The caller chooses
    // whether to retry, without parsing localized socket error messages.
    static final class TransferFailure extends IOException {
        final String code;

        TransferFailure(URI uri, int status, IOException cause) {
            super("Network error (" + uri.getHost() + "): " +
                (cause.getMessage() == null ? cause.getClass().getSimpleName() : cause.getMessage()), cause);
            boolean temporary = cause instanceof SocketException || cause instanceof SocketTimeoutException ||
                cause instanceof UnknownHostException || cause instanceof EOFException ||
                status == 408 || status == 429 || status == 500 || status == 502 || status == 503 || status == 504;
            code = cause instanceof TooLarge ? "SOURCE_TOO_LARGE" : temporary ? "TRANSIENT_NETWORK" : null;
        }
    }

    enum RequestPolicy {
        DISCOVERY(4, 4, 5), GITHUB(5, 8, 25), MIRROR(8, 15, 25),
        METADATA(15, 30, 60), ORIGINAL(15, 30, 0);

        final int connectMs, idleMs;
        private final int totalSeconds;

        RequestPolicy(int connect, int idle, int totalSeconds) {
            this.connectMs = connect * 1000;
            this.idleMs = idle * 1000;
            this.totalSeconds = totalSeconds;
        }

        static RequestPolicy forUrl(URI uri, boolean original) {
            if (uri.toString().equals("https://nxm-eu-bagl.nexon.com/patch/server_info.json")) return DISCOVERY;
            if (GitHubFile.RAW.equals(uri.getHost())) return GITHUB;
            if ("gh-proxy.com".equals(uri.getHost()) || "cdn.jsdelivr.net".equals(uri.getHost())) return MIRROR;
            // Project SEKAI media uses fetchAllowlisted. Only bucket listings are metadata.
            if ("storage.sekai.best".equals(uri.getHost()) && uri.getRawQuery() == null) return ORIGINAL;
            return original ? ORIGINAL : METADATA;
        }

        // A zero deadline leaves the socket's per-read inactivity timeout in charge.
        // Bound small lookups so a trickling response cannot hold up discovery or fallback.
        long deadlineNanos(URI uri, long started) {
            if (totalSeconds == 0 || ((this == GITHUB || this == MIRROR) &&
                uri.getPath().endsWith("/resdata_no_hash.json"))) return 0;
            return started + totalSeconds * 1_000_000_000L;
        }
    }

    static long size(JSONObject spec, String field, long fallback) throws IOException {
        if (!spec.has(field)) return fallback;
        Object n = spec.opt(field);
        if (!(n instanceof Number) || ((Number) n).doubleValue() != ((Number) n).longValue() ||
            ((Number) n).longValue() <= 0 || ((Number) n).longValue() > MAX_BYTES) {
            throw new IOException("Invalid " + field + " limit.");
        }
        return ((Number) n).longValue();
    }

    static String hex(byte[] digest) {
        String digits = "0123456789abcdef";
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(digits.charAt((b >>> 4) & 15)).append(digits.charAt(b & 15));
        return sb.toString();
    }

    static MessageDigest digest(String algorithm) {
        try {
            return MessageDigest.getInstance(algorithm);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static String key(String text) {
        return hex(digest("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
    }

    final URI uri;
    final long bytes;
    final String key;
    private final String sha256;
    private final String md5;
    private final String sha1;
    private final String crc;

    OriginalSource(JSONObject spec, JSONObject cn) throws IOException, JSONException {
        String cnUrl = cn.getString("url");
        uri = allowed(spec.getString("url"), cnUrl);
        bytes = size(spec, "bytes", 0);
        if (bytes == 0 || bytes > size(spec, "maxBytes", MAX_BYTES)) {
            throw new IOException("Invalid catalog asset size.");
        }
        crc = spec.optString("crc", "");
        if (!crc.isEmpty() && (!crc.matches("[0-9]{1,10}") || Long.parseLong(crc) > 0xffffffffL)) {
            throw new IOException("Invalid CRC32.");
        }
        sha1 = spec.optString("sha1", "").toLowerCase(Locale.ROOT);
        md5 = spec.optString("md5", "").toLowerCase(Locale.ROOT);
        String hash = spec.optString("sha256", "").toLowerCase(Locale.ROOT);
        if (uri.toString().equals(cnUrl)) {
            if (bytes != cn.getLong("bytes") || !crc.equals(cn.getString("crc")) ||
                (!hash.isEmpty() && !hash.equals(cn.getString("sha256")))) {
                throw new IOException("Invalid Blue Archive CN snapshot.");
            }
            hash = cn.getString("sha256");
        }
        sha256 = hash;
        if ((!sha256.isEmpty() && !sha256.matches("[0-9a-f]{64}")) ||
            (spec.has("sha1") && !sha1.matches("[0-9a-f]{40}")) ||
            (spec.has("md5") && !md5.matches("[0-9a-f]{32}")) ||
            (sha256.isEmpty() && crc.isEmpty() && sha1.isEmpty() && md5.isEmpty())) {
            throw new IOException("Missing or invalid catalog checksum.");
        }
        checkHost(uri);
        key = key(uri + "|" + bytes + "|" + crc + "|" + sha256 + "|" + sha1 + "|" + md5);
    }

    void checkHost(URI current) throws IOException {
        String host = current.getHost();
        if ((!sha1.isEmpty() && !host.equals(GFL_US) && !host.equals(GFL_CN)) ||
            (!md5.isEmpty() && !host.equals(BA_GL))) {
            throw new IOException("Unexpected host for publisher checksum.");
        }
    }

    /** Streaming verification, also used for originals retained across restarts. */
    final class Check {
        private final MessageDigest strong = digest("SHA-256");
        private final MessageDigest publisher = !sha1.isEmpty() ? digest("SHA-1") :
            !md5.isEmpty() ? digest("MD5") : null;
        private final CRC32 crc32 = new CRC32();
        private long received;

        void update(byte[] buf, int count) {
            received += count;
            strong.update(buf, 0, count);
            if (publisher != null) publisher.update(buf, 0, count);
            crc32.update(buf, 0, count);
        }

        String crcValue() {
            return Long.toString(crc32.getValue());
        }

        String verify() throws IOException {
            String actual = hex(strong.digest());
            if (received != bytes || (!crc.isEmpty() && !crcValue().equals(crc)) ||
                (!sha256.isEmpty() && !actual.equals(sha256)) ||
                (publisher != null && !hex(publisher.digest()).equals(sha1.isEmpty() ? md5 : sha1))) {
                throw new IOException("Catalog checksum mismatch.");
            }
            return actual;
        }
    }
}
