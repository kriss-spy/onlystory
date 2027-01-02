package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.app.UiAutomation;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.PowerManager;
import android.os.SystemClock;
import android.system.Os;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.Bridge;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Live tests. The target APK contains no test script or synthetic stories.
 * Use a clean install and an English device, as on a fresh Test Lab run.
 */
@RunWith(AndroidJUnit4.class)
public class StoryPlaybackTest {
    private static final String TAG = "OnlystoryTest";
    // An unaccelerated SDK emulator can take minutes just to create Chromium's
    // renderer. Keep the original deadlines on hardware and live story runs.
    private final long webViewTimeout = Long.parseLong(InstrumentationRegistry.getArguments()
            .getString("webViewTimeoutMillis", "60000"));

    @Before public void blockTestHosts() {
        String hosts = InstrumentationRegistry.getArguments().getString("blockHosts", "");
        if (!hosts.isEmpty()) {
            OnlystoryPlugin.blockedHostsForTests = new HashSet<>(Arrays.asList(hosts.split(",")));
            Log.i(TAG, "Simulated unavailable hosts: " + hosts);
        }
    }

    @After public void resetHosts() {
        OnlystoryPlugin.blockedHostsForTests = Collections.emptySet();
    }

    @Test public void projectSekai() throws Exception { exercise("pjsk-cn-event-1000065"); }
    @Test public void projectSekaiMainStory() throws Exception { exercise("pjsk-cn-unit-4"); }
    @Test public void girlsFrontline() throws Exception { exercise("gfl1-1-1-1"); }
    @Test public void blueArchiveChoices() throws Exception { exercise("ba-jp-11000"); }
    @Test public void blueArchive() throws Exception { exercise("ba-jp-11001"); }

    private void exercise(String id) throws Exception {
        String script;
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("story-playback.js"),
                StandardCharsets.UTF_8))) {
            script = reader.lines().collect(Collectors.joining("\n"));
        }
        String fault = id.equals("ba-jp-11000") ? "network" : id.startsWith("gfl1-") ? "storage" : "";
        JSONObject online = launch(id, script, null, fault, false);
        try {
            // A new Activity and WebView cannot reuse the original JS heap, blobs or audio buffers.
            // Block external traffic in both transports without changing the lab device's radios.
            OnlystoryPlugin.offlineForTests = true;
            JSONObject offline = launch(id, script, online.getString("passage"));
            assertTrue(id + " missing online audio", online.has("audio"));
            assertTrue(id + " missing offline audio", offline.has("audio"));
        } finally {
            OnlystoryPlugin.offlineForTests = false;
        }
    }

    JSONObject launch(String id, String script, String resume) throws Exception {
        return launch(id, script, resume, "", false);
    }

    JSONObject launch(String id, String script, String resume, String fault,
            boolean simulateConnectivity) throws Exception {
        File files = InstrumentationRegistry.getInstrumentation().getTargetContext().getFilesDir();
        File media = new File(files, "onlystory-media");
        int mode = -1;
        boolean offline = resume != null;
        String phase = id + (offline ? " offline" : " online");
        Log.i(TAG, phase + " starting");
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            if (offline) {
                scenario.onActivity(activity -> {
                    Bridge bridge = activity.getBridge();
                    WebView view = bridge.getWebView();
                    view.setWebViewClient(new MainActivity.MediaClient(bridge) {
                        @Override public WebResourceResponse shouldInterceptRequest(
                                WebView view, WebResourceRequest request) {
                            Uri url = request.getUrl();
                            if (("http".equals(url.getScheme()) || "https".equals(url.getScheme()))
                                    && !"localhost".equals(url.getHost()) && !"127.0.0.1".equals(url.getHost())) {
                                Log.i(TAG, "Blocked offline request to " + url.getHost());
                                return new WebResourceResponse("text/plain", "UTF-8", null);
                            }
                            return super.shouldInterceptRequest(view, request);
                        }
                    });
                    // The local sync fixture needs navigator.onLine. Both HTTP
                    // transports stay blocked, even while simulating connectivity.
                    view.setNetworkAvailable(simulateConnectivity);
                });
            }
            long start = SystemClock.elapsedRealtime();
            while (!"true".equals(eval(scenario, "!!document.querySelector('.app-header')"))) {
                if (SystemClock.elapsedRealtime() - start > webViewTimeout)
                    fail(phase + " startup failed: " + eval(scenario, "document.body?.innerText.slice(0,500)"));
                SystemClock.sleep(300);
            }
            String begin = script + "\nvoid runStoryTest(" + JSONObject.quote(id) + ","
                    + (offline ? JSONObject.quote(resume) : "null") + "," + JSONObject.quote(fault) + ")";
            eval(scenario, begin);
            String last = "";
            long timeout = offline ? 90000 + webViewTimeout : (id.startsWith("ba-") ? 720000 : 360000);
            if (webViewTimeout > 60000) start = SystemClock.elapsedRealtime();
            while (SystemClock.elapsedRealtime() - start < timeout) {
                String result = eval(scenario, "window.storyTest");
                if (!result.equals(last)) {
                    Log.i(TAG, phase + " " + result);
                    last = result;
                }
                JSONObject state = new JSONObject(result);
                if (state.has("failure")) fail(phase + " " + state.getString("failure"));
                if (state.has("action")) {
                    switch (state.getString("action")) {
                        case "background":
                            if ("true".equals(InstrumentationRegistry.getArguments().getString("sleepScreen"))) {
                                sleepAndWake();
                                break;
                            }
                            scenario.moveToState(Lifecycle.State.CREATED);
                            SystemClock.sleep(3000);
                            scenario.moveToState(Lifecycle.State.RESUMED);
                            break;
                        case "read-only":
                            // Exercise a real failed media write without filling the lab device.
                            assertTrue(media.isDirectory() || media.mkdirs());
                            mode = Os.stat(media.getPath()).st_mode & 0777;
                            Os.chmod(media.getPath(), mode & ~0222);
                            assertTrue("Media directory still writable", !media.canWrite());
                            break;
                        case "disconnect":
                            File[] retained = new File(files, "onlystory-originals")
                                    .listFiles((dir, name) -> name.endsWith(".bin"));
                            assertTrue("No originals retained", retained != null && retained.length > 0);
                            Log.i(TAG, phase + " retained originals: " + retained.length);
                            OnlystoryPlugin.offlineForTests = true;
                            break;
                        case "restore":
                            if (mode >= 0) {
                                Os.chmod(media.getPath(), mode);
                                mode = -1;
                            }
                            OnlystoryPlugin.offlineForTests = false;
                            break;
                        default:
                            fail("Unknown checkpoint: " + state);
                    }
                    eval(scenario, "delete window.storyTest.action");
                }
                if (state.has("passage")) return state;
                SystemClock.sleep(750);
            }
            throw new AssertionError(phase + " timed out: " + last);
        } finally {
            if (!offline) OnlystoryPlugin.offlineForTests = false;
            if (mode >= 0) Os.chmod(media.getPath(), mode);
        }
    }

    // Only opt in on a dedicated lab emulator without a lock credential.
    private static void sleepAndWake() throws Exception {
        UiAutomation ui = InstrumentationRegistry.getInstrumentation().getUiAutomation();
        PowerManager power = InstrumentationRegistry.getInstrumentation().getTargetContext()
                .getSystemService(PowerManager.class);
        try {
            command(ui, "input keyevent KEYCODE_SLEEP");
            SystemClock.sleep(3000);
            assertTrue("Display stayed on", !power.isInteractive());
        } finally {
            command(ui, "input keyevent KEYCODE_WAKEUP");
            command(ui, "wm dismiss-keyguard");
        }
        SystemClock.sleep(1500);
        assertTrue("Display stayed off", power.isInteractive());
        Log.i(TAG, "Verified noninteractive then interactive display");
    }

    private static void command(UiAutomation ui, String command) throws Exception {
        try (ParcelFileDescriptor.AutoCloseInputStream output =
                new ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command))) {
            while (output.read() != -1) { /* Wait for the shell command to finish. */ }
        }
    }

    private String eval(ActivityScenario<MainActivity> scenario, String expression) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(expression, value -> {
            result.set(value);
            done.countDown();
        }));
        assertTrue("WebView stopped responding", done.await(webViewTimeout, TimeUnit.MILLISECONDS));
        return String.valueOf(result.get());
    }
}
