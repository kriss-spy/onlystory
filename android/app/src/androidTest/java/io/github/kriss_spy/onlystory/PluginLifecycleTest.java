package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public class PluginLifecycleTest {
    @Test public void lateMediaAndDownloadCallsAreCancelled() {
        OnlystoryPlugin plugin = new OnlystoryPlugin();
        List<String> results = new ArrayList<>();
        PluginCall call = new PluginCall(null, "Onlystory", "late", "getMedia", new JSObject()) {
            @Override public void reject(String message, String code) {
                results.add(code);
            }
        };
        plugin.handleOnDestroy();
        plugin.getMedia(call);
        plugin.prepareOriginal(call);
        assertEquals(Arrays.asList("ABORTED", "ABORTED"), results);
    }
}
