package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.stream.Collectors;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Test;

/** Invoked one phase per process by restartlab on a clean device. */
public class ColdStartPhase {
    @Test public void read() throws Exception {
        String phase = InstrumentationRegistry.getArguments().getString("phase");
        Assume.assumeNotNull(phase);
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        int version = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode;
        assertEquals("updated".equals(phase) ? 2 : 1, version);
        SharedPreferences prefs = context.getSharedPreferences("restart-test", Context.MODE_PRIVATE);
        boolean offline = !"online".equals(phase);
        String resume = prefs.getString("passage", null);
        assertEquals(offline, resume != null);
        Log.i("RestartLab", phase + " version=" + version + " resume=" + resume);
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("story-playback.js")))) {
            OnlystoryPlugin.offlineForTests = offline;
            JSONObject result = new StoryPlaybackTest().launch("gfl1-1-1-1",
                    reader.lines().collect(Collectors.joining("\n")), resume);
            assertTrue("No playback", result.has("audio"));
            assertTrue(prefs.edit().putString("passage", result.getString("passage")).commit());
        } finally {
            OnlystoryPlugin.offlineForTests = false;
        }
    }
}
