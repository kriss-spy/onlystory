package io.github.kriss_spy.onlystory;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle state) {
        registerPlugin(OnlystoryPlugin.class);
        registerPlugin(OnlystoryMediaPlugin.class);
        super.onCreate(state);
        bridge.setWebViewClient(new MediaClient(bridge));
        bridge.getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                WebView view = bridge.getWebView();
                if (view.canGoBack()) view.goBack();
                else moveTaskToBack(true);
            }
        });
    }

    public static class MediaClient extends BridgeWebViewClient {
        public MediaClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (request.getUrl().toString().startsWith("https://localhost/private/")) {
                WebResourceResponse response = OnlystoryPlugin.interceptMedia(view.getContext(), request);
                if (response != null) return response;
            }
            return super.shouldInterceptRequest(view, request);
        }
    }
}
