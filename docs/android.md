# Android

Onlystory packages its web reader in a Capacitor WebView. It needs a current Android System WebView, a 64-bit ARM or x86 device, and Android 7.0 (API 24) or later. The minimum SDK is an installation floor. Emulator testing covers Android 15 and 16.

## Reading offline

1. Open the catalog and select a story. Blue Archive and Project SEKAI include pinned catalogs. For Girls’ Frontline, let the startup sync finish or choose **Downloads → Storage → Sync GFL1**.
2. Tap **Download and import**. Keep the app open until **Available offline on this device** appears. Use Wi-Fi for large downloads. Blue Archive can require several hundred megabytes for a single story.
3. Tap **Read story**. Installed stories remain under **Downloads → Installed**. The reader saves your passage locally. Use **Downloads → Storage** to check collection sizes or clear retained source files. Clearing originals preserves prepared chapters.
4. Use **Settings → Library → App installation** to check GitHub for updates. Install the signed APK over the current installation to keep your data. Uninstalling clears the app-private library and reading progress.

**Girls’ Frontline 2** has no Android downloader or library import. To read GFL2 stories, use the web reader with a [local library prepared on a computer](asset-setup-for-agents.md#girls-frontline-2).

## Network recovery

Keep Onlystory in the foreground during a transfer. If a required server is unreachable, the error identifies its host. Switch networks or connect to a VPN, then choose **Retry**. A failed sync leaves the last usable catalog in place. Retrying a story can reuse completed, verified originals and prepared files. A partially transferred file starts over. Avoid **Clear original files** between attempts.

Large Android transfers can continue as long as data keeps arriving. Publisher databases, resource bundles and Project SEKAI media time out after 30 seconds without data. The large GFL1 manifests keep their shorter inactivity limits of eight seconds on GitHub and 15 seconds on a mirror. Small metadata requests still have total time limits so that a slow response cannot delay fallback indefinitely.

- **Girls’ Frontline 1** uses the US story text. Android tries the US resource manifest and CDN first. If a transfer fails, it looks up remaining assets and audio cues in the CN manifest, then verifies the CN files against their own sizes and SHA-1 values. Releases may split bundles differently. Missing regional equivalents can still require US access.
- **Blue Archive** keeps JP and Global media separate. If the bundled Global discovery request to `nxm-eu-bagl.nexon.com` stalls for five seconds, sync shows **Global snapshot** with its version. The snapshot can omit newer stories. Its database and media still require `ba.dn.nexoncdn.co.kr`. The CN translation database cannot replace them. Custom endpoints keep their own discovery behavior.
- **Project SEKAI** can sync GitHub metadata while scenarios, Live2D or voices on `storage.sekai.best` remain unavailable. Android retries a temporarily interrupted file or directory request up to twice. A changed motion file needs a reviewed checksum. Changing networks will not fix a file that fails that check.

### GitHub mirrors

The Android bridge tries direct GitHub first. For a stalled request, an HTTP error, or a file rejected by the importer, it can try a commit-pinned copy through [GH-Proxy](https://gh-proxy.com/terms), then [jsDelivr](https://github.com/jsdelivr/jsdelivr/blob/master/Terms%20of%20Use.md) for files up to 20 MB. This conservative cap follows [jsDelivr's file limit](https://github.com/jsdelivr/jsdelivr/issues/18268). The GFL1 manifests exceed it. Only reviewed public data files are eligible. Publisher hosts, credentials, custom URLs, and app updates never go through this route.

Direct sync checks the live tables. Mirrors use the APK's reviewed revision, so they can lag upstream. The reader checks mirrored lengths and Git blob IDs, or the existing SHA-256 for packaged Blue Archive originals. It rejects known version regressions. If a new catalog needs files outside these pins, use direct access or a newer APK.

Run `node scripts/pin-android-github.mjs` to refresh the GFL1 and Project SEKAI pins from GitHub before a release. Review the diff in `scripts/android-github-pins.tsv`. Each repository header records a commit and, for GFL1 US, a data version. The following rows contain the blob ID, byte count and encoded path. Normal builds reuse the checked-in pins. Blue Archive originals use `src/downloads/ba/sources.json`.

### Verification for issue 117

The build 2 phone report confirmed that the first Blue Archive story worked. GFL1 failed near the end of the download and Project SEKAI failed on an early main story. The exact chapters, network and error messages are unknown. The following checks separate server connectivity and local importer replays from phone playback.

#### Aliyun Hangzhou

On 2027-01-01 a temporary private Function Compute job in `cn-hangzhou` made full HTTPS requests without a VPN. The test used the pins in the 0.4.6 debug APK (SHA-256 `85d88eeb16e07e437ccf99d6cc7486acdb0662a7a6ec1e82732cee5611d5fc77`). The comparison covered 25 Project SEKAI files across five regions, nine GFL1 files and two Blue Archive originals. Recorded responses from a separate replay run are excluded from these counts.

| Source        | Verified | Observations                                                                               |
| ------------- | -------- | ------------------------------------------------------------------------------------------ |
| Direct GitHub | 3 of 36  | 29 connections reset and four requests timed out.                                          |
| GH-Proxy      | 36 of 36 | Both regional GFL1 manifests passed, including the 28,499,550-byte US file in 45 seconds.  |
| jsDelivr      | 31 of 34 | Three CN Project SEKAI requests reset. The app excludes the two GFL1 manifests over 20 MB. |

The Aliyun gateway cut off two grouped requests after 60 seconds. The comparison uses the individual retries for the two manifests. The database results below also come from individual requests. Two extended JP attempts returned no measurements and are excluded. These figures describe one datacenter run. Carrier networks can behave differently.

- **GFL1** — Both US and CN `asset_textes` and NPC-Kalin bundles for `gfl1-1-1-1` matched their respective publisher sizes and SHA-1 values. Both CDNs were reachable, so the test requested them separately. It did not force the Android app to switch regions.
- **Project SEKAI** — The CN scenario, Live2D settings and model for `pjsk-cn-event-1000065` matched the recipe. Two spoken JP lines had different MD5 values at the original sizes. The reader verified the new files against the current directory listing in a local replay.
- **Blue Archive Global** — EU discovery timed out. The reader selected `Global snapshot 1.93.454564` in replay. The release manifest, full 329,715,712-byte database and sample image passed verification. The 160,763,904-byte CN translation database also verified separately.
- **Blue Archive JP** — Discovery returned JP 1.76. The JSON table index returned HTTP 403. The reader parsed the binary index in replay. The live database on `prod-clientpatch.bluearchiveyostar.com` reached 84,937,604 of 233,021,440 bytes at build 1's 180-second deadline. A 360-second diagnostic run stopped at 175,193,516 bytes. The separate JP 1.73 snapshot database timed out once, then downloaded in 77 seconds and matched its pinned SHA-256. The prologue image also verified.

Locally, the Android Java verifier matched all 12 captured GH-Proxy URLs and file digests. Replaying the Hangzhou responses with a simulated native transport through the TypeScript bridge and importers added 1,541 US GFL1 episodes and 128 CN Project SEKAI episodes beyond the built-in catalog. No complete chapter was installed or played during these tests.

#### Inactivity timeout in debug build 2

The second 0.4.6 debug APK uses version code 2 and the same signing certificate as build 1. A local JVM test ran the compiled Android transfer loop against two HTTP streams. The stream that sent one byte every 12 seconds finished in 36 seconds. The stream that stopped after one byte timed out after 30 seconds. This test also backdated the start of both requests by six minutes to exercise the old deadline.

A separate Aliyun Hangzhou retest on 2027-01-01 used the same 30-second read timeout without a total download deadline. The live JP 1.76 database reached 103,371,127 bytes at three minutes and 197,851,083 bytes at six minutes. It finished in 438.9 seconds with all 233,021,440 bytes and matched the binary table's CRC32 (`1931037718`). The longest gap between body reads was 892 ms. This was an HTTPS transfer on the server. Phone playback still needs verification.

#### Main stories in debug build 3

On 2027-01-01 a second round of Aliyun Hangzhou tests checked the opening main stories.

- **Project SEKAI** — All 13 sampled CN main-story scripts matched after retrying three failed connections. In VIRTUAL SINGER’s `pjsk-cn-unit-4` (秘密练习), the server returned 5,032 bytes for `face_smile_01.motion3.json` against a 4,886-byte limit. Replaying this file with the original limits reproduced the failure. The updated importer accepts 35 additional Luka facial motion files by exact size and SHA-256. Each matched its directory entry. Removing the new final parameter and adjusting the curve and point counts reproduced each previous file’s SHA-256. A local replay of 秘密练习 with ten captured inputs and 75 simulated cache hits decoded 51 passages. A second import reused the cache without network requests.
- **GFL1** — The complete US and CN background archives for `gfl1-1-1-1` matched their publisher checksums in Hangzhou. The Android importer now extracts the required blocks from large Unity 2018 backgrounds and processes one GFL1 story at a time. Local comparisons matched all 431 US and 429 CN textures with the full decoder. The first chapter reopened in a simulated Android bridge using real backgrounds, portraits and a generated audio test tone. This verifies extraction and reduces memory use. The cause of the reported phone failure is unconfirmed.

Build 3 has not been tested on a physical phone. For the next device test, include `pjsk-cn-unit-4` and Leo/need’s prologue (`pjsk-cn-unit-50000`) alongside the stories below.

#### Development VPS and emulator

On 2027-01-01 the following checks ran from the development VPS.

| Game and region     | Source and result                                                                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GFL1 US and CN      | Direct US sync found 1,541 stories. Both regional metadata bundles matched their own sizes and SHA-1 values. GH-Proxy returned the full CN manifest and US `1-1-1.txt` with matching Git blob IDs.                                                                                          |
| Blue Archive Global | EU discovery timed out. The reader selected the labeled 1.93.454564 snapshot after five seconds. The full 329,715,712-byte database matched its SHA-256. A background matched its MD5.                                                                                                      |
| Blue Archive JP     | The notice index responded. Both pinned prologue JSON files from GH-Proxy matched the packaged SHA-256 values.                                                                                                                                                                              |
| Project SEKAI       | The importer accepted mirrored tables for CN, JP, EN, KR and TC with a simulated direct timeout. Both mirrors returned the expected CN `events.json`. Separate scenario, Live2D model settings and JP voice requests for `pjsk-cn-event-1000065` returned HTTP 403 on `storage.sekai.best`. |

In a separate Android 15 emulator check, the mirror verifier rejected same-size corruption in GFL1 `version.json` and Project SEKAI CN `eventStoryUnits.json` and accepted both intact files. The emulator received the files over ADB. This check did not exercise networking or playback.

On 2027-01-02 the [automated checks](#check-a-debug-apk-without-a-phone) detected seven changed Project SEKAI motion files with debug build 2. Build 3 verified all 14 selected files from Hangzhou. The GFL1 and Blue Archive JP script requests both recovered from direct connection resets through GH-Proxy. The installed build passed all three Android 15 native checks. The reader checks passed separately in Chromium with the APK’s web assets and a simulated bridge.

#### Android 16 WebView

On 2027-01-02 an accelerated Android 16 emulator running WebView 133.0.6943.137 reproduced a media read error in build 3. Requesting bytes 1–3 from a numbered test file returned bytes 2–4. Reads near the end failed. The app and WebView both applied the starting offset. The app now bounds the stream at the requested end and lets [WebView seek to the start](https://github.com/chromium/chromium/blob/133.0.6943.137/components/embedder_support/android/util/input_stream_reader.cc#L17-L30) and [set the response length](https://github.com/chromium/chromium/blob/133.0.6943.137/components/embedder_support/android/util/android_stream_reader_url_loader.cc#L294-L309).

The private build 4 candidate passed all four instrumentation tests on that emulator, including six byte ranges, the Project SEKAI retry prompts, the GFL2 notice and recovery from an interrupted GFL1 save through the next passage. The test used a synthetic GFL1 chapter and blocked external downloads. All 14 selected files also passed a separate Hangzhou check. The original GFL1 phone failure remains unconfirmed.

#### Phone verification

For field testing, use a clean test profile per run. Start without a VPN and run foreground sync from **Downloads → Storage**. Test GFL1 `gfl1-1-1-1`, Project SEKAI `pjsk-cn-event-1000065`, and Blue Archive `ba-jp-11000`. Also select Global and test discovery and a Global story separately. Record the APK checksum, device, Wi-Fi or mobile carrier, VPN state, game, region, story, serving hosts, sync version or error, install result, rendered scene, audio and passage advancement. The debug APK logs host and received byte counts under `OnlystorySource`. Confirm actual playback before recording success.

Background the app during a transfer and resume. For a blocked story, record the host and retry on a different connection without clearing downloads. After success, relaunch offline and advance a passage. Repeat the direct route outside mainland China. Keep simulated host failures, server probes and phone results separate.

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

## Check a debug APK without a phone

Use Python 3.10+, the Android build tools above and an English Android SDK emulator. For development, run the app and its tests together on a host with hardware acceleration. The following Linux example assumes the SDK is installed under `$HOME/Android/Sdk`. Substitute an AVD from `emulator -list-avds` if needed.

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
emulator -accel-check
emulator -list-avds
npm run verify:android -- --avd Medium_Phone_API_36.0
```

When the build and emulator run on different machines, keep the signing key on the build host. Run `node scripts/build-android.mjs --candidate` there. Transfer the app and test APKs from `android/app/build/outputs/apk/{debug/app-debug.apk,androidTest/debug/app-debug-androidTest.apk}` to the device host through a private connection. Check their SHA-256 values against the build host. On the device host, use a disposable copy of an existing accelerated AVD.

```sh
python3 scripts/test-android.py --avd Medium_Phone_API_36.0 \
  --apk app-debug.apk --test-apk app-debug-androidTest.apk
```

Supplying both APKs skips the build and JVM unit tests on the device host. Run `./gradlew :app:testDebugUnitTest` in `android/` on the build host. For mainland checks there, run `python3 scripts/verify-android-cn.py <apk> --run` on the same app APK. The runner uses `-gpu swangle` with KVM on Linux because direct SwiftShader crashed during startup on the test host.

The runner leaves files in `release/` unchanged. It checks the package name, debug flag and matching signing keys before installing the app and test APK. Use a dedicated test profile with no existing installation of Project SEKAI's opening chapter. The disposable AVD inherits the selected AVD's data and discards changes on exit. On Linux without KVM, software emulation can take many minutes to start. On a disposable AOSP userdebug image with `su`, the runner allows extra time for Android services by setting `ro.hw_timeout_multiplier` to 20 when unset. Software rendering uses a 400 × 780 surface at 160 dpi. This only affects the temporary guest. See `.cache/android-lab/emulator.log` for startup diagnostics.

For T3 Code’s device panel, enable **Use devices** and **Agents can use devices** in **Settings → Integrations → Devices**, then start a new agent session. For an emulator already open in T3 Code, use `adb devices` on the same device host, then replace the `--avd` option and its name with `--serial emulator-5554` using the displayed serial. This mode installs both APKs in place and leaves the emulator open. Set `ONLYSTORY_VERSION_CODE` to at least the installed build number when rebuilding. The runner rejects physical devices.

On an emulator with a working WebView, omit `--split` to run the following checks together in the installed app with external story downloads disabled.

- Check plugin shutdown, convert a generated silent ADX sample to Vorbis, interrupt a native write, retry it and read across the chunk boundary from a new storage instance.
- In the installed WebView, check the GFL2 availability notice. Open Project SEKAI `pjsk-cn-unit-4`, simulate an interruption and a changed file, then tap Retry and check the actual native offline error.
- On a disposable AVD, sync a synthetic GFL1 chapter. The test reports connectivity to the catalog while blocking external traffic in WebView and the native bridge. Remove the temporary file during the final write, verify that the partial story remains hidden, retry, open the saved story and advance to the second passage. This fixture would change the test catalog, so the runner skips it with `--serial`.

Use `npm run verify:android -- --avd onlystory35 --split` if Android WebView cannot start. WebView crashed during startup under software emulation on the development VPS with Android 15 (WebView 124 and 133) and Android 16 (WebView 133). In this mode, the native checks run on Android and Playwright runs the same reader tests against the web bundle extracted directly from the APK in memory. The Chromium test uses a simulated Capacitor bridge and blocks external requests. It always uses an isolated profile and includes the GFL1 fixture. Install the Playwright browser once with `npx playwright install chromium` if needed. A passing split run leaves the Android WebView integration unverified.

The optional `--cn` check uses the configured Aliyun CLI profile and may incur Function Compute fees. It creates a private function in `cn-hangzhou`, checks selected non-audio opening-story files for GFL1, Blue Archive JP and Project SEKAI CN, then deletes the function and verifies removal. It sends the check code, URLs and expected hashes. The APK stays local. Direct and fallback requests are reported separately. The command fails if either the emulator or mainland checks fail.

Use `python3 scripts/verify-android-cn.py <apk>` to list the checks locally or append `--run` to execute just the Hangzhou checks. To test the runner itself without a device or credentials, run `python3 scripts/test-android.test.py` and `python3 scripts/verify-android-cn.test.py`.

These checks cover selected transfers and offline recovery. They do not confirm a full live chapter download, playback on real hardware or connectivity through a specific mobile carrier.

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

The Blue Archive 11001 test also backgrounds the app during the download. The interrupted 11000 test checks the blocked host and network guidance before retrying. To force a GFL1 regional fallback on a clean test device, add `--environment-variables blockHosts=gfus-cdn.sunborngame.com` to the instrumentation run. Use `blockHosts=raw.githubusercontent.com` in a separate run to exercise GitHub mirrors. These switches simulate host failures only in a debuggable APK.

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
