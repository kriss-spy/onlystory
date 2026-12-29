# Standalone Onlystory

The Windows and Linux desktop applications bundle the app runtime and work without a deployed
Onlystory backend. Original story assets download from the recorded public
sources and are processed on the user's machine. The web build uses the same
importer and offline library. The current release files, sizes and SHA-256 hashes
are listed in `release/artifacts-current.json`; compare downloads against
`release/SHA256SUMS.txt`. Older verification records identify their own builds and
do not establish verification of a newly rebuilt artifact.

Game covers, event covers, title logos, group logos and school emblems are
bundled with the app under `/catalog-art/`. They are available before downloading
a story and are included in the web app's offline shell. Story media remains a
separate download or import. The same catalog bundle goes into Windows, Linux
and web packages.

Settings → Language → App language selects English, Chinese or Japanese for the
whole app. The choice is saved on this device and included in progress backups.
Catalog language and Text language remain separate settings for titles and
dialogue.

## Using the desktop app

Run `Onlystory-0.4.2-portable-x64.exe`, or install
`Onlystory-0.4.2-Setup-x64.exe`. The portable executable needs no installation;
its saved library still lives in the current user's app-data folder. These are
unsigned builds.

On Linux x64, extract `Onlystory-0.4.2-linux-x64.tar.gz`, open a terminal in
the extracted directory and run `./onlystory-desktop`. If your archive tool drops
the executable permission, restore it with `chmod +x onlystory-desktop`. Run it as
your normal desktop user. This archive needs a graphical Linux desktop and the
system libraries required by Electron. Packaging on Windows does not verify
Linux launch, audio, downloads or offline restart; those checks must run on Linux.
The Linux archive is portable and has no installer. Its saved library uses the
current user's app-data directory, rather than the extracted application folder.

To check for a new desktop version, open **Settings → Library → App installation**.
Choose **Stable** (default) or **Stable + prereleases** under **Update channel**,
then select **Check for updates**. Onlystory remembers your choice. Switching to
Stable while running a preview keeps your version until a newer stable release
is available. Earlier versions without the picker need one manual upgrade.

Select **Download update** to fetch and verify the matching x64 package from
GitHub. Once your story downloads finish, choose **Restart and update** on
Linux or portable Windows, or **Open installer** on installed Windows. Confirm
when you're ready to close Onlystory. Portable updates need a writable folder
and leave the old copy in place. If the app can't install the package, use
**View release on GitHub**.

On Linux, point your app menu shortcut at `~/.local/bin/onlystory`. If that
symbolic link points directly to the running `onlystory-desktop` executable,
the updater switches it to the new copy. Older updaters through 0.4.4 leave
the link unchanged, so point it at the new executable once after upgrading.
Custom scripts, links to other builds and shortcuts to versioned folders stay
unchanged. Update those shortcuts and portable Windows shortcuts manually.

Onlystory opens the last game you used. Pin a different startup game in
**Settings → Library**. Use the game switcher or **Ctrl+K** to browse another
catalog. Choose **Library** in the command palette to see all games and recent
stories together. Click **Download** on an event, chapter or story to save it
offline. Open a story and choose **Download & Read** to start reading as soon
as the files are ready. Right-click or use **…** for more actions, including
marking stories read and removing downloaded media.

For a batch, choose **Select**, tick events or stories, then click **Download**
with the selected count. Escape exits selection. **Downloads** shows active
transfers. Open **Queue** to cancel, retry or review past transfers, **Installed**
to manage offline stories, and **Storage** to check space and sync catalogs.

## Supported sources

- Every imported Blue Archive JP story in the pinned library: Japanese text,
  Spine models, backgrounds, voices, music, effects and supported movies.
  Completely aligned chapters also include official global English dialogue and
  choices. Recipes cover the prologue, main, group and event stories. See
  [the English coverage and exclusions](ba-english-verification.json).
- Every imported Project SEKAI CN main-story and event chapter, with Japanese
  media: 125 main-story chapters and 1,498 event chapters in this snapshot.
  Browse or search the PJSK catalog by chapter or event title.
  Select several chapters to queue them. Each chapter includes its text, Live2D,
  backgrounds, music, voices, effects and any supported movies or performances.

The 128 additional CN event chapters whose original scripts return 404 cannot be
downloaded. They remain outside the available library, rather than being marked
downloadable. The [source check](pjsk-unavailable-source-check.json) records the
current responses. This is CN main and event coverage, not every regional,
card-side or special story in the game.

For Girls’ Frontline 1, choose **Downloads → Storage → Sync GFL1** if the
catalog is empty, then select an event and click **Download**. Both the browser
and desktop app save music and sound effects for offline playback. If an older
browser download is silent, open the event, use **⋯ → Download again** on the
individual story, then reopen it when the download finishes. This keeps your
reading progress and bookmarks. Choose **Enable audio** if your browser pauses
playback.

Girls’ Frontline 2 requires a local library host with the imported chapters.

The BA downloader verifies each file's size and SHA-256, keeps verified originals
for retry, and processes up to eight source downloads concurrently. Cancel
stops active requests. Verified files are reused after retry or restart;
interrupted files restart from the beginning. Import progress and cancellation
also work while navigating within the app. Keep the process open until import
finishes. Only a completed import marks the chapter installed.

PJSK uses the same mirror and browser downloader on desktop and the web. Pinned
recipes contain dependency metadata and model-reference edits, with no story or
media bodies. Recipes are compressed and loaded on selection; the PWA does not
precache all chapter instructions on startup. Downloaded originals are verified
with SHA-256, or the pinned upstream size and MD5 for deferred voice files.
Up to three chapters share a twelve-request queue and reuse verified cached
media. Canceling a queued chapter leaves active chapters running. Files survive
retry and restart, and chapters become installed only after all dependencies and
generated script/model settings pass verification. Queued jobs themselves do not
survive quitting the app; select unfinished chapters again to resume from saved
files.

PJSK installation inventories live in the media cache, with one small pointer per
chapter in the saved library. This keeps the full catalog's installation index
below localStorage's quota. Startup checks inventory dependencies and reuses
checks for shared files; missing or malformed inventories mark the affected
chapter for download again.

After installation, **Read story** opens the existing reader. The chapter remains
available after restarting the app without internet access. Preferences, reading
progress and bookmarks use the existing local storage format. Removing an episode
offers Undo for 30 seconds. Cleanup then removes unreachable cached media while
preserving shared dependencies used by other chapters. Original source packs and
native conversion caches remain separately retained for reuse.

The app starts a static loopback host inside the executable, bound only to
`127.0.0.1`. It serves bundled UI code and playback runtimes, rejects `/private/`
requests, and closes with the app. This needs no external hosting, account, domain
or paid service. A saved local port preserves the browser storage origin between
launches. If another process occupies that saved port, startup reports the error
instead of silently switching to an empty library origin.

Electron's renderer has Node integration disabled, context isolation, sandboxing
and normal web security enabled. Its preload exposes the pinned BA source reader,
cancellation and a fixed media converter. It accepts no arbitrary URLs, command
arguments or filesystem paths from the renderer. External source links open in
the system browser. The importer
worker allows the decoder's generated codec bindings; the renderer uses Pixi's
CSP-compatible uniform interpreter.

## Using the web app

`Onlystory-web.zip` contains the static web application, without game media.
Serve its contents over HTTPS with SPA fallback to `index.html`. The existing PWA
controls install it in a separate window and prepare offline launch.

For a local Linux or Windows browser test, install Node.js 22.12 or newer,
extract the ZIP, open a terminal in that directory and run:

```sh
node serve.mjs
```

Open `http://127.0.0.1:4173` in Chrome or Chromium. Keep the terminal open while
setting up the app and importing or downloading stories. Do not open `index.html`
through `file://`. The runner binds only to loopback, serves app links through
`index.html`, and returns 404 for missing files and `/private/` requests. Set
`PORT` before launch if 4173 is occupied, then keep that address consistent for
saved browser data. This local test needs no public host, domain or HTTPS
certificate. Browser offline installation works on the loopback address.

Chapter recipes are fetched on selection and excluded from startup precaching.
The generated release manifest records the rebuilt archive's actual size and
checksum. [web-release-verification.json](web-release-verification.json) is
historical evidence for the artifact named in that record.

PJSK downloads directly in the browser. For BA, **Import original files** provides
source links, a missing-file checklist, and file or folder selection. Users download
the originals through their browser, then select them in Onlystory. The importer
recognizes both the upstream filenames and the canonical recipe filenames,
verifies their contents, and builds the chapter locally. This avoids requiring
Fetch CORS access to the official BA host. The browser and desktop apps have separate
storage profiles. Selecting multiple BA chapters with the toolbar opens one
original-folder chooser in the browser; the desktop app fetches them directly.
BA imports run in sequence and reuse verified shared outputs and decoded database
rows between chapters.

## Building

```sh
npm ci
npm run check
npm run test:desktop-sources
npm run desktop:build -- --platform=win32
npm run desktop:build -- --platform=linux
npm run package:web
```

`desktop:build` builds the web app and prepares the isolated Electron application.
The explicit `win32` target produces a Windows x64 portable executable and NSIS
installer under `release/`; `linux` produces an x64 `tar.gz` archive there. Without
`--platform`, it uses the build machine's platform. Each target packages its own
FFmpeg binary and Electron runtime. Linux runtime verification still requires a
Linux machine.
Electron's pinned runtime must be downloaded on the build machine first. Running
`npm run desktop:dev` downloads it if necessary; `npx install-electron --no` is
also supported by the pinned Electron package. No original BA downloads, native
Python environment or extraction tools are needed to compile the checked-in
import recipe.

For local development, keep the Vite library server running in the existing
`psmux -L codex` session. Its URL is `http://127.0.0.1:4173`.

```powershell
npm run desktop:prepare
$env:ONLYSTORY_DEV_URL='http://127.0.0.1:4173/'
npm run desktop:dev
```

`package:web` archives the existing `dist/` build. Rebuild first after source
changes. The release includes runtime license notices under `vendor/`, including
the reviewed Vorbis header attribution.

## Verification

### Desktop regression tests

Run `npm run desktop:prepare` followed by `npm run test:desktop`. After a
production build such as `npm run check`, use `npm run desktop:prepare -- --skip-build`
to reuse it. The test starts Electron twice with a temporary profile. It simulates
an unavailable Blue Archive version service, a GFL1 download failure and retry,
a bad media checksum and an upgrade from a cached app shell. It reopens the
downloaded story offline. CI runs this test and the GFL1 download and Blue
Archive sync browser tests on pull requests to main, pushes to main and version tags.

### Packaged prereleases

Use the unpacked executables from the actual release builds with their catalogs.
On headless Linux, prefix each command with `xvfb-run -a`.

```sh
npm run verify:release
npm run verify:upgrade -- /path/to/previous-executable /path/to/candidate-executable
```

`verify:release` uses `release/linux-unpacked/onlystory-desktop` or
`release/win-unpacked/Onlystory.exe` by default. Set `ONLYSTORY_EXE` to override
the path. Allow several minutes and bandwidth for a full GFL1 event. The test
checks startup and manual catalog sync, downloads a Blue Archive event chapter, Quantum Fluctuations and a
voiced Project SEKAI chapter, then restarts with external requests blocked.
It checks the saved Blue Archive catalog, requires the BA reader to open offline without integrity warnings and opens the other downloaded stories,
including the first and last GFL1 replay chapters for live catalogs. Prepared GFL1 catalogs also require all six additional scenes and open one offline.

`verify:upgrade` runs the previous version, then the candidate twice with the
same temporary profile. It checks the displayed version on the first launch,
the startup game, a bookmarked branch and cached media. Both commands remove
their temporary profiles when finished.

### Blue Archive release coverage

`npm run verify:release` first requires `npm run verify:ba-stories`. This checks
every JP and Global script group in the two source databases, including event
continuations, internal test sequences and script groups without passages. It compiles story graphs,
checks reader decoding and scene step alignment, and writes regional counts,
diagnostics and failures under `.cache/ba-audit/`. It does not download media.
By default the audit uses the two versioned database cache entries in
`scripts/ba-audit.test.mjs`. Set `BA_JP_DATABASE` and `BA_GL_DATABASE` to the
corresponding original ExcelDB.db paths to check another pair of versions.
Missing inputs fail verification. The logs include the hashes actually tested.

The packaged release step downloads one BA chapter. For a full media test, set
`ONLYSTORY_EXE` to the freshly built candidate and run
`npm run verify:ba-downloads -- --all`. This selects both regions, starts up
to three downloads at once and checks reader startup after one offline restart
per batch of up to eight stories. Set `BA_SWEEP_WORKERS=4` to run four batches
in parallel with up to twelve active downloads. The default is one worker.
The sweep accepts one to six workers. Each worker syncs a separate profile and
must see the same regional story IDs before taking batches from the queue.
The full sweep unregisters the service worker before closing the online
window to avoid an Electron debugger startup stall. The bundled shell must
register it again offline with the original Cache Storage and IndexedDB intact.
The verifier deletes each story’s cached media after its offline check, keeping
files needed by later stories in the batch. It deletes the temporary profile
after each batch. A single worker retains up to 1 GiB of original source packs
between batches for checksum validation and reuse. Parallel workers each retain
up to 512 MiB in addition to the active batch. The verifier removes those packs at
the end of the region. Allow substantial network traffic and time. The verifier
records results in `.cache/ba-native-verification/` and fails on installation
errors, integrity warnings or failed offline opens. Use `--region=jp` or
`--region=gl` to limit the run, or replace `--all` with
`--groups=10000010,10000040` for a targeted run. The verifier exercises
reader startup. It also decodes each installed movie offline and seeks to
95% of its duration. This does not exercise every passage or every branch.

The optional `BA_MUSIC_LIBRARY` directory applies only to the verification
runner. When set, the runner uses matching local media for soundtrack and
movie requests. An optional `BA_VIDEO_INSPECTION` JSONL report can identify
video-only assets by exact URL and byte size. Each row contains
`[region, filename, url, bytes, trackTypes]`. Only a single `["vide"]`
track qualifies. Use inspected container metadata from the same release.
The downloader still verifies the catalog checksum. A missing local
match for other media blocks verification and remains eligible for
retry. The desktop downloader does not read this setting.

Set `BA_SWEEP_ID` to a unique run name to resume an interrupted sweep with
the same build and catalog. The verifier skips stories already logged as
`cleaned`, retains their failures and rejects a changed list of story IDs.
To retry only failed stories, set `BA_RETRY_LOG` to the previous JSONL file,
choose a fresh `BA_SWEEP_ID` and run the same command with `--all`. The new
log records the exact target IDs. Keep both values unchanged when resuming.
Only completed checks with a failed verdict enter the retry list, including
those with playback warnings and blocked media checks.

### Additional source and packaging checks

```sh
npm run verify:desktop
npm run verify:ba-downloads
node scripts/verify-desktop-pjsk.mjs
node scripts/smoke-portable.mjs
npx playwright test --config playwright.pwa.config.ts tests/pwa/local-import.spec.ts
```

Set `PJSK_CHAPTER` to another catalog episode ID to exercise its real-source
download and offline restart. To regenerate the pinned catalog from the retained
maintainer imports, run `npm run build:pjsk-download-catalog`. To check all chapter
and model reconstructions using the production browser compiler, set
`PJSK_VERIFY_CATALOG=1` and run `npx vitest run src/downloads/pjsk-catalog.test.ts`.
Normal app builds use the checked-in recipes and need no maintainer media cache.

Desktop verification downloads from the real sources, imports BA, closes the
process, relaunches the saved profile, disables networking and follows the source
choice prompts through completion. Aligned chapters also switch JP/EN at the same
passage and resume English offline. PJSK verification checks Live2D and all passages
after offline restart and decodes every cached voice. Set `ONLYSTORY_EXE` to the
unpacked release executable to run those checks against the packaged application.

The web UI test needs the retained originals and input-path list from
`scripts/probe-ba-browser-import.mjs`. It rejects a corrupted original without
publishing media, imports while navigating away, and reopens the real reader
offline. Its host serves `dist/` only and rejects all game-file requests.

Evidence and screenshots are saved under `.cache/desktop-verification/`,
`.cache/desktop-pjsk-verification/` and the Playwright test output directory.
The all-BA native verifier uses a fresh profile and saved original source packs,
deliberately leaves one original uncached for a real HTTPS download, then closes
the app and reopens its installed chapters with both native and browser networking
disabled. Its `--live` option fetches every required original again. Evidence is
saved under `.cache/ba-native-verification/` and records which originals were
reused, the live response, and the chapters checked.
The [original browser feasibility proof](ba-browser-import.md) documents the
prologue texture and audio reference comparisons. The full BA library now has
[download recipes](ba-download-recipes.md) built from the pinned JP originals.
The existing Unity 3D cutscene barriers remain reader limitations. Other games'
unresolved source formats and mobile import limits remain separate work.

Use `release/artifacts-current.json` and `release/SHA256SUMS.txt` for the current
Windows, Linux and static web artifacts. The
[earlier release verification record](standalone-verification.json) includes
live-download, packaged-app, offline-restart and isolated NSIS install/uninstall
results for its recorded Windows artifacts. Those results are historical and must
not be treated as a Linux runtime check or a test of a different checksum.

The [PJSK catalog verification record](pjsk-download-verification.json) covers the
expanded 0.2.0 release, the full compiler/model reconstruction check, real-source
downloads, offline reading and current unavailable sources.

Packaging uses [Electron's security model](https://www.electronjs.org/docs/latest/tutorial/security)
and [electron-builder's Windows targets](https://www.electron.build/v26/docs/win/).
