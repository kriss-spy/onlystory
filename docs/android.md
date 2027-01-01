# Android

Onlystory packages its web reader in a Capacitor WebView. It needs a current Android System WebView, a 64-bit ARM or x86 device, and Android 7.0 (API 24) or later. The minimum SDK is an installation floor. Device testing so far uses Android 15.

## Reading offline

1. Open the catalog and select a story. Blue Archive and Project SEKAI include pinned catalogs. For Girls’ Frontline, let the startup sync finish or choose **Downloads → Storage → Sync GFL1**.
2. Tap **Download and import**. Keep the app open until **Available offline on this device** appears. Use Wi-Fi for large downloads. Blue Archive can require several hundred megabytes for a single story.
3. Tap **Read story**. Installed stories remain under **Downloads → Installed**. The reader saves your passage locally. Use **Downloads → Storage** to check collection sizes or clear retained source files. Clearing originals preserves prepared chapters.
4. Use **Settings → Library → App installation** to check GitHub for updates. Install the signed APK over the current installation to keep your data. Uninstalling clears the app-private library and reading progress.

## Build

Use Node.js 22.12 or newer, JDK 21 and an Android SDK with platform 36 and build tools 35 and 36. Set ANDROID_HOME to the SDK root. The checked-in Gradle wrapper supplies Gradle.

```sh
npm ci
npm run android:build
(cd android && ./gradlew :app:testDebugUnitTest)
```

The build generates missing empty catalogs, builds the Android bundle under `.cache/android-dist`, syncs Capacitor, compiles the app and instrumentation APKs, checks bundled files byte for byte, and writes a debug APK and SHA-256 checksum under `release/`. The Android Vite mode derives the pinned Blue Archive catalog from verified compressed recipes. A neutral file extension prevents automatic decompression by Android packaging tools.

The native bridge restricts remote downloads to reviewed HTTPS sources and checks publisher digests and lengths where available. Originals and prepared media live under the app's private files directory. WebView serves media through its local HTTPS origin, including byte ranges. No TCP port is opened. The BA worker stages output in Cache Storage during extraction, then moves the completed files to native storage. The profile and dynamic catalog still use WebView local storage and IndexedDB.

Android media conversion uses the FFmpegKit audio distribution and Android MediaCodec. Keep the bundled third-party notices and source references with the package. Review the native library licenses before distributing releases.

## Firebase Test Lab

Run against a clean test device with an English UI and internet access. This uploads the two debug APKs, consumes test quota and downloads game content on the test device. Substitute a Google Cloud project with Firebase Test Lab enabled.

```sh
gcloud firebase test android run --project="$PROJECT_ID" \
  --type instrumentation --timeout=30m --no-auto-google-login \
  --app=android/app/build/outputs/apk/debug/app-debug.apk \
  --test=android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk \
  --device model=MediumPhone.arm,version=35,locale=en,orientation=portrait
```

The story tests drive the actual UI and check live downloads, rendered scenes, audio activity, passage advancement and saved progress. They stop and resume the Activity during reading. Blue Archive cancels a partial download, checks that originals remain, retries with native HTTP disabled, then restores access and retries again. Girls’ Frontline temporarily removes write permission from the prepared media directory and checks recovery. This tests write failure without filling the device. A timeout can trigger up to two taps on Retry. Look for `timeoutRetries` and `recoveredError` in the OnlystoryTest log.

The offline phase creates a new Activity and WebView with external web and native download requests blocked. Project SEKAI reports five seconds of WebView animation callback intervals in `frameTiming`. These measure scheduling only. The native codec tests use generated silent samples and video frames.

To exercise screen sleep and wake on a dedicated emulator without a lock credential, add `--environment-variables sleepScreen=true` to the command above. This replaces the Activity stop and resume step with display power events and checks Android's interactive state.

### Cold start and APK replacement

The separate restartlab controller stays alive while the reader stops. It runs Girls’ Frontline online, force-stops the reader, checks offline continuation in a new process, installs a higher version code with the same debug key, then checks offline continuation again. The test uses two builds from the same sources to exercise Android package replacement. It does not cover data migrations between releases, a device reboot or radio settings. Run after `npm run android:build` from the repository root on a clean lab emulator.

```sh
(
  set -e
  cd android
  apk=app/build/outputs/apk
  lab=restartlab/build/outputs/apk
  ONLYSTORY_VERSION_CODE=2 ./gradlew :app:assembleDebug
  cp "$apk/debug/app-debug.apk" "$apk/update.apk"
  ONLYSTORY_VERSION_CODE=1 ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest \
    :restartlab:assembleDebug :restartlab:assembleDebugAndroidTest
  gcloud firebase test android run --project="$PROJECT_ID" \
    --type instrumentation --timeout=12m --no-auto-google-login \
    --app="$lab/debug/restartlab-debug.apk" \
    --test="$lab/androidTest/debug/restartlab-debug-androidTest.apk" \
    --additional-apks="$apk/debug/app-debug.apk,$apk/androidTest/debug/app-debug-androidTest.apk" \
    --other-files="/data/local/tmp/onlystory-update.apk=$apk/update.apk" \
    --device model=MediumPhone.arm,version=35,locale=en,orientation=portrait
)
```

## Release

Use a persistent private signing key backed up outside this repository. Configure ONLYSTORY_KEYSTORE (absolute path), ONLYSTORY_STORE_PASSWORD, ONLYSTORY_KEY_ALIAS, ONLYSTORY_KEY_PASSWORD and an increasing integer ONLYSTORY_VERSION_CODE in the release environment. A debug APK and a production APK use different signatures. Use a separate test device to avoid uninstalling a production library.

Run `npm run android:release`. Verify the signature with the Android SDK's apksigner, then install and test the candidate. For a matching existing release tag, upload the APK and checksum alongside the desktop assets.

```sh
version=$(node -p "require('./package.json').version")
apk="release/Onlystory-$version-android.apk"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs "$apk"
gh release upload "v$version" "$apk" "$apk.sha256"
```

The Android update check only offers releases containing the matching versioned APK. The Android package installer enforces signing identity when updating.
