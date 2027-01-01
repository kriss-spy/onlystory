package io.github.kriss_spy.restartlab;

import static org.junit.Assert.assertTrue;

import android.os.ParcelFileDescriptor;
import android.util.Log;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.stream.Collectors;
import org.junit.Test;

// A separate package keeps the runner alive while Android stops or replaces the reader.
public class RestartTest {
    private static final String APP = "io.github.kriss_spy.onlystory";

    private String shell(String command) throws Exception {
        ParcelFileDescriptor pipe = InstrumentationRegistry.getInstrumentation()
                .getUiAutomation().executeShellCommand(command);
        try (BufferedReader input = new BufferedReader(new InputStreamReader(
                new ParcelFileDescriptor.AutoCloseInputStream(pipe)))) {
            String output = input.lines().collect(Collectors.joining("\n"));
            Log.i("RestartLab", command + "\n" + output);
            return output;
        }
    }

    private void phase(String name) throws Exception {
        shell("am force-stop " + APP);
        assertTrue("Reader still running", shell("pidof " + APP).trim().isEmpty());
        String output = shell("am instrument -w -e class " + APP + ".ColdStartPhase -e phase "
                + name + " " + APP + ".test/androidx.test.runner.AndroidJUnitRunner");
        assertTrue(name + " failed: " + output, output.contains("OK (1 test)"));
    }

    @Test public void coldStartAndUpdate() throws Exception {
        phase("online");
        phase("cold");
        String result = shell("pm install -r /data/local/tmp/onlystory-update.apk");
        assertTrue(result, result.contains("Success"));
        phase("updated");
    }
}
