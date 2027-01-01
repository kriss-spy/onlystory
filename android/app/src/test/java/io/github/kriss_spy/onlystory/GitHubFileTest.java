package io.github.kriss_spy.onlystory;

import static org.junit.Assert.*;

import java.io.IOException;
import java.io.StringReader;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class GitHubFileTest {
    private static final String COMMIT = "a".repeat(40);
    private static final String REPO = "gf-data-tools/gf-data-us";
    private static final String ROOT = "https://raw.githubusercontent.com/" + REPO + "/main/";
    private static final String SCRIPT = "asset/avgtxt/one%20two.txt";

    private Map<String, GitHubFile> pins() throws IOException {
        // Git blob ID of "hello\n".
        return GitHubFile.read(new StringReader("@\t" + REPO + "\t" + COMMIT + "\tversion1\n"
            + "ce013625030ba8dba906f756967f9e9ca394464a\t6\t" + SCRIPT + "\n"
            + "a".repeat(40) + "\t28499550\tresdata_no_hash.json\n"));
    }

    @Test public void pinsAreExactAndDoNotGrantGeneralAccessToProxyHosts() throws Exception {
        Map<String, GitHubFile> files = pins();
        assertEquals("version1", files.get(ROOT + SCRIPT).version);
        assertEquals("ce013625030ba8dba906f756967f9e9ca394464a", files.get(ROOT + SCRIPT).storyKey());
        assertNull(files.get(ROOT + "resdata_no_hash.json").storyKey());
        for (String other : Arrays.asList(ROOT + SCRIPT + "?secret", ROOT + "test.txt",
                ROOT.replace("/main/", "/next/") + SCRIPT, ROOT + SCRIPT + "#fragment")) {
            assertNull(files.get(other));
        }
        for (String endpoint : Arrays.asList("https://gh-proxy.com/" + ROOT + SCRIPT,
                "https://cdn.jsdelivr.net/gh/" + REPO + "@main/" + SCRIPT)) {
            assertThrows(IOException.class, () -> OriginalSource.allowed(endpoint, ""));
            assertThrows(IOException.class, () -> OriginalSource.redirect(URI.create(ROOT + SCRIPT), endpoint, ""));
        }
    }

    @Test public void triesExactCommitOnBothMirrorsAndRejectsTruncationAndSameSizeCorruption() throws Exception {
        GitHubFile pin = pins().get(ROOT + SCRIPT);
        for (String bad : Arrays.asList("hell", "stale\n", "hello\n!", "timeout")) {
            List<String> urls = new ArrayList<>();
            String result = pin.fallback(uri -> {
                urls.add(uri.toString());
                if (urls.size() == 1 && bad.equals("timeout")) throw new SocketTimeoutException();
                GitHubFile.Check check = pin.new Check();
                String data = urls.size() == 1 ? bad : "hello\n";
                for (byte b : data.getBytes(StandardCharsets.UTF_8)) check.update(new byte[]{b}, 1);
                check.verify();
                return data;
            });
            assertEquals("hello\n", result);
            assertEquals(Arrays.asList("https://gh-proxy.com/https://raw.githubusercontent.com/" + REPO +
                "/" + COMMIT + "/" + SCRIPT, "https://cdn.jsdelivr.net/gh/" + REPO + "@" + COMMIT +
                "/" + SCRIPT), urls);
        }
        assertThrows(IOException.class, () -> pin.fallback(uri -> {
            pin.new Check().verify();
            return null;
        }));
    }

    @Test public void largeManifestsSkipJsDelivrAndKeepIdleLimit() throws Exception {
        GitHubFile file = pins().get(ROOT + "resdata_no_hash.json");
        List<URI> attempts = new ArrayList<>();
        assertThrows(IOException.class, () -> file.fallback(uri -> {
            attempts.add(uri);
            throw new IOException("offline");
        }));
        assertEquals(1, attempts.size());
        assertEquals("gh-proxy.com", attempts.get(0).getHost());
        URI manifest = URI.create(ROOT + "resdata_no_hash.json");
        OriginalSource.RequestPolicy direct = OriginalSource.RequestPolicy.forUrl(manifest, false);
        assertEquals(8000, direct.idleMs);
        assertEquals(0, direct.deadlineNanos(manifest, 123));
        OriginalSource.RequestPolicy mirror = OriginalSource.RequestPolicy.forUrl(attempts.get(0), false);
        assertEquals(15000, mirror.idleMs);
        assertEquals(0, mirror.deadlineNanos(attempts.get(0), 123));
        assertEquals(25_000_000_123L, direct.deadlineNanos(URI.create(ROOT + SCRIPT), 123));
    }

    @Test public void onlyPinnedBlueArchiveOriginalsKeepTheirRef() throws Exception {
        String root = "https://raw.githubusercontent.com/ba-archive/blue-archive/";
        GitHubFile file = GitHubFile.original(URI.create(root + COMMIT + "/story.json"), 123);
        assertEquals("https://gh-proxy.com/" + root + COMMIT + "/story.json", file.fallback(URI::toString));
        assertNull(GitHubFile.original(URI.create(root + "main/story.json"), 123));
        assertNull(GitHubFile.original(URI.create(root + COMMIT + "/story.json?token=1"), 123));
        assertNull(GitHubFile.original(URI.create("https://storage.sekai.best/file.json"), 123));
    }

    @Test public void bundledPinsCoverTheReaderRequests() throws Exception {
        try (var reader = Files.newBufferedReader(Paths.get("../../scripts/android-github-pins.tsv"))) {
            Map<String, GitHubFile> files = GitHubFile.read(reader);
            assertNull(files.get(ROOT + "version.json").storyKey());
            for (String name : Arrays.asList("version.json", "stc/story_playback.json", "stc/story_util.json",
                    "asset/table/story_playback.txt", "asset/table/story_util.txt", "asset/avgtxt/1-1-1.txt",
                    "asset/avgtxt/profiles.txt", "resdata_no_hash.json")) {
                assertNotNull(name, files.get(ROOT + name).version);
            }
            assertNotNull(files.get(ROOT.replace("gf-data-us", "gf-data-ch") + "resdata_no_hash.json"));
            for (String region : Arrays.asList("", "-cn", "-en", "-kr", "-tc")) {
                String base = "https://raw.githubusercontent.com/Sekai-World/sekai-master-db" + region + "-diff/main/";
                assertNotNull(files.get(base + "character2ds.json").storyKey());
                for (String name : Arrays.asList("events", "eventStories", "unitStories", "eventStoryUnits", "character2ds"))
                    assertNotNull(base + name, files.get(base + name + ".json"));
            }
        }
    }
}
