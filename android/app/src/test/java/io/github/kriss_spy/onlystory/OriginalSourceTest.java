package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import java.io.EOFException;
import java.io.IOException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import javax.net.ssl.SSLHandshakeException;
import org.junit.Test;

public class OriginalSourceTest {
    private static final String SNAPSHOT = "https://static-hs.bluearchive-cn.com/snapshot.db";

    @Test public void onlyTemporaryDownloadFailuresAreRetryable() {
        URI uri = URI.create("https://storage.sekai.best/sekai-jp-assets/example?prefix=private");
        for (int status : new int[] {408, 429, 500, 502, 503, 504}) {
            OriginalSource.TransferFailure error = new OriginalSource.TransferFailure(uri, status,
                new IOException("Upstream source returned HTTP " + status));
            assertEquals("TRANSIENT_NETWORK", error.code);
            assertEquals("Network error (storage.sekai.best): Upstream source returned HTTP " + status,
                error.getMessage());
        }
        for (IOException error : new IOException[] {new SocketException(), new SocketTimeoutException(),
                new UnknownHostException(), new EOFException()}) {
            assertEquals("TRANSIENT_NETWORK", new OriginalSource.TransferFailure(uri, 0, error).code);
        }
        for (int status : new int[] {200, 301, 400, 403, 404, 501}) {
            assertNull(new OriginalSource.TransferFailure(uri, status, new IOException()).code);
        }
        assertNull(new OriginalSource.TransferFailure(uri, 0, new SSLHandshakeException("TLS")).code);
        assertEquals("SOURCE_TOO_LARGE",
            new OriginalSource.TransferFailure(uri, 200, new OriginalSource.TooLarge()).code);
    }

    @Test public void slowOriginalsAndSekaiMediaHaveReadTimeoutsWithoutAnOverallDeadline() {
        for (String url : new String[] {
            "https://prod-clientpatch.bluearchiveyostar.com/version/TableBundles/ExcelDB.db",
            "https://ba.dn.nexoncdn.co.kr/Preload/TableBundles/ExcelDB.db",
            "https://gf-cn.cdn.sunborngame.com/pc3080/example.ab",
            "https://storage.sekai.best/sekai-jp-assets/scene.mp4", SNAPSHOT
        }) {
            URI uri = URI.create(url);
            boolean original = !uri.getHost().equals("storage.sekai.best");
            OriginalSource.RequestPolicy policy = OriginalSource.RequestPolicy.forUrl(uri, original);
            assertEquals(15000, policy.connectMs);
            assertEquals(30000, policy.idleMs);
            assertEquals(0, policy.deadlineNanos(uri, 123));
        }
    }

    @Test public void discoveryAndBucketListingsStillHaveTotalLimits() {
        URI discovery = URI.create("https://nxm-eu-bagl.nexon.com/patch/server_info.json");
        URI listing = URI.create("https://storage.sekai.best/sekai-jp-assets/?list-type=2");
        assertEquals(5_000_000_123L, OriginalSource.RequestPolicy.forUrl(discovery, false)
            .deadlineNanos(discovery, 123));
        assertEquals(60_000_000_123L, OriginalSource.RequestPolicy.forUrl(listing, false)
            .deadlineNanos(listing, 123));
    }

    @Test public void acceptsReviewedSources() throws Exception {
        for (String url : new String[] {
            "https://storage.sekai.best/sekai-jp-assets/?prefix=bg%2F",
            "https://raw.githubusercontent.com/Sekai-World/sekai-master-db-diff/main/events.json",
            "https://raw.githubusercontent.com/gf-data-tools/gf-data-us/main/version.json",
            "https://gfus-cdn.sunborngame.com/android/test",
            "https://gf-cn.cdn.sunborngame.com/android/test",
            "https://nxm-eu-bagl.nexon.com/patch/server_info.json",
            "https://ba.pokeguy.dev/com.YostarJP.BlueArchive/1.2.3/GameMainConfig.json",
            "https://ba.zmkimu.com/gl", SNAPSHOT
        }) assertEquals(url, OriginalSource.allowed(url, SNAPSHOT).toString());
    }

    @Test public void rejectsUntrustedSourcesAndTraversal() {
        for (String url : new String[] {
            "http://storage.sekai.best/", "https://storage.sekai.best.other.test/",
            "https://storage.sekai.best:444/", "https://user@storage.sekai.best/",
            "https://127.0.0.1/", "https://raw.githubusercontent.com/other/path",
            "https://raw.githubusercontent.com/Sekai-World/../other/path",
            "https://raw.githubusercontent.com/Sekai-World/%2E%2e/other/path",
            "https://raw.githubusercontent.com/gf-data-tools/a%2Fb",
            "https://ba.zmkimu.com/cn", "https://ba.zmkimu.com/jp?extra=1",
            "https://ba.pokeguy.dev/other", SNAPSHOT + "?extra=1"
        }) assertThrows(url, IOException.class, () -> OriginalSource.allowed(url, SNAPSHOT));
    }

    @Test public void rechecksRedirectsBeforeFollowing() throws Exception {
        URI from = URI.create("https://storage.sekai.best/one");
        assertEquals("https://storage.sekai.best/two", OriginalSource.redirect(from, "/two", SNAPSHOT).toString());
        for (String url : new String[] {
            "https://example.com/", "//example.com/a", "../path", SNAPSHOT, "https://ba.zmkimu.com/jp"
        }) assertThrows(url, IOException.class, () -> OriginalSource.redirect(from, url, SNAPSHOT));
        assertThrows(IOException.class, () -> OriginalSource.redirect(URI.create(SNAPSHOT), from.toString(), SNAPSHOT));
    }
}
