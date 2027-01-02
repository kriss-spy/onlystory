package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import android.util.Base64;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Check the APK's final write and retry independently of the WebView renderer. */
@RunWith(AndroidJUnit4.class)
public class MediaStorageTest {
    private final String key = "https://localhost/private/test-" + UUID.randomUUID() + ".json";

    private PluginCall chunk(String value, boolean append, boolean complete) {
        JSObject data = new JSObject().put("key", key).put("contentType", "application/json")
                .put("append", append).put("complete", complete)
                .put("base64", Base64.encodeToString(value.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
        return new PluginCall(null, "Onlystory", "test", "putMedia", data);
    }

    @Test public void interruptedPublicationAndRetry() throws Exception {
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        PreparedMedia media = new PreparedMedia(context);
        PluginCall finish = chunk("", true, true);
        try {
            media.put(chunk("[1,", false, false));
            assertNull(media.intercept(key, null));
            media.remove(finish);
            assertThrows(IOException.class, () -> media.put(finish));
            assertNull(media.intercept(key, null));

            media.put(chunk("[1,", false, false));
            media.put(chunk("2]", true, false));
            media.put(finish);
            // Reopen from disk. The requested range spans the two chunks.
            var response = new PreparedMedia(context).intercept(key, "bytes=1-3");
            assertEquals(206, response.getStatusCode());
            assertEquals("bytes 1-3/5", response.getResponseHeaders().get("Content-Range"));
            assertNull(response.getResponseHeaders().get("Content-Length"));
            try (InputStream body = response.getData()) {
                // WebView computes the range against available() and skips
                // the starting offset before its first read.
                assertEquals(4, body.available());
                assertEquals(1, body.skip(1));
                assertEquals(3, body.available());
                assertEquals('1', body.read());
                assertEquals(',', body.read());
                assertEquals('2', body.read());
                assertEquals(-1, body.read());
            }
            try (InputStream tail = media.intercept(key, "bytes=-2").getData()) {
                assertEquals(5, tail.available());
                assertEquals(3, tail.skip(3));
                assertEquals('2', tail.read());
                assertEquals(']', tail.read());
                assertEquals(-1, tail.read());
            }
            assertEquals(416, media.intercept(key, "bytes=5-").getStatusCode());
        } finally {
            media.remove(finish);
        }
        assertNull(media.intercept(key, null));
    }
}
