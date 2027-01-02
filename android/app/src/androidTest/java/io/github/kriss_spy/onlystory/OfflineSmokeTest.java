package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.stream.Collectors;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Run on an English test profile without an existing install of the opening chapter. */
@RunWith(AndroidJUnit4.class)
public class OfflineSmokeTest {
    private static String script(AssetManager assets, String name) throws Exception {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                assets.open(name), StandardCharsets.UTF_8))) {
            return reader.lines().collect(Collectors.joining("\n"));
        }
    }

    @Test public void openingStoryRecovery() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        int flags = instrumentation.getTargetContext().getApplicationInfo().flags;
        assertTrue("Native offline mode requires a debug APK", (flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        var assets = instrumentation.getContext().getAssets();
        String test = script(assets, "offline-smoke.js");
        // Only a disposable emulator may receive the temporary GFL1 catalog.
        boolean disposable = "true".equals(InstrumentationRegistry.getArguments().getString("disposable"));
        if (disposable)
            test += "\n" + script(assets, "gfl1-storage.js");
        try {
            OnlystoryPlugin.offlineForTests = true;
            // Reuse the playback harness's offline WebView, timeout and failure reporting.
            var result = new StoryPlaybackTest().launch("pjsk-cn-unit-4", test, "offline-smoke", "", disposable);
            assertEquals("offline-smoke", result.getString("passage"));
        } finally {
            OnlystoryPlugin.offlineForTests = false;
        }
    }
}
