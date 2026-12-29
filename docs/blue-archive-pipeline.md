# Blue Archive story pipeline

The standalone app can reconstruct every currently imported BA chapter from the
pinned originals using [download recipes](ba-download-recipes.md). That importer
shares this pipeline's story and scene compilers. It does not require the
maintainer's prepared `public/private` library on the user's machine.

Open `/games/ba` or `/read/ba/ba-jp-11000`. Prologue script 11000 has Japanese and verified official global English text, original backgrounds/CGs, six animated Spine characters and expressions, 118 Japanese voice clips, four looping music tracks and original sound effects, including emotion bubbles. All seven response prompts preserve their real branches. Reader saves, seeking, bookmarks and downloads use the common reader.

## Reproduce

Install Git, uv, .NET 10 SDK and ffmpeg, then run:

```powershell
npm ci
npm run acquire:ba
npm run acquire:ba-english
npm run test:ba-import
npm test
npm run build
npx playwright test tests/ba*.spec.ts --workers=1
```

The acquisition command uses the preserved JP catalog and verifies its downloads. A completely empty-cache bootstrap has not been rerun as a single command. The downloader automatically resolves missing source dependencies for APK inspection; Cpp2IL schema generation is unnecessary for this targeted media package.

`acquire:ba` provisions [Blue Archive Asset Downloader](https://github.com/ZM-Kimu/Blue-Archive-Asset-Downloader) at revision `ac4598977abb46cf11574446fe799aed59842b3a`, resolves the JP Android catalog, and resolves only the media and bundles referenced by the selected chapter definitions in `scripts/ba-library.json`. Pass `--groups=11000` to acquire just the prologue. Catalog resolution may download the game APK and build the downloader's runtime inspector. It keeps NuGet configuration inside `.cache`, without changing user settings. No account credentials are needed.

The current cached catalog identifies game version `1.73.459696`. Repeated runs retain this catalog and verify cached downloads against its byte sizes and CRC32. To deliberately acquire a newer catalog, first preserve the current `.cache/ba-jp-assets` and `.cache/ba-jp-catalog.json`, then move them aside. Packaging stops on missing resources or unsupported script commands. A future catalog may need adapter changes.

`scripts/ba-assets.py` runs in the downloader's UnityPy environment. It extracts referenced Spine 4.2 skeletons, atlas pages, original emoji sprites, effect textures and WAV sound effects, and copies referenced backgrounds and Ogg music/voices. Two voice references use split files in this JP build; ffmpeg concatenates the ordered parts. The resulting `assets.json` records source URLs, CRCs, sizes, SHA-256 hashes and metadata-table hashes. Every packaged file enters the episode download inventory. Raw packs remain in the ignored cache.

Emotion commands have implicit audio even when the source row's `Sound` field is empty.
`src/playback/ba/emotion-sounds.json` maps authored tokens to the original
`SFX_Emoticon_Motion_*` clips. The semantic names match the pinned
`ScenarioCharacterEmotionExcelTable` and BA Archive renderer at revision
`4ddc9ee241f6028d724346acda190155dc98aaf6`; `[?]` uses `Question`, while `[?!]`
uses `Surprise`. Original clips come from the verified official
`FullPatch_Prologue_000.zip` audio bundle. Native packaging includes only the clips
needed by each chapter, and browser recipes include their verified extraction
selectors. Emotion audio uses sound-effects volume independently of reduced
motion; seek reconstruction does not replay past cues.

For an existing prepared library with verified shared clips, run
`scripts/ba-assets.py --definitions scripts/ba-library.json --emotion-audio-only`
in the downloader environment, followed by
`node scripts/publish-ba-emotion-sounds.mjs`. This updates manifests, scene assets,
catalog revisions and compressed offline recipes while preserving imported text.
Normal acquisition includes emotion audio automatically.

The independently written renderer uses `@esotericsoftware/spine-webgl` 4.2.120. Its license accompanies both the public vendor directory and the packaged media. See [the runtime license](../public/vendor/spine/LICENSE). Game media retains its original ownership; source-code licensing does not grant game-asset rights.

## Soundtrack links

The reader identifies music by the imported file's SHA-256 after Web Audio
starts the source. Scenario IDs can select a different recording number
(`10034` selects `Theme_34.ogg`), and live imports rename files. The reader
shows unlisted edits without a link and skips ambient `AMB_` clips. Looking
up a track works offline. Only opening the link needs a network connection.

To regenerate `src/playback/ba/soundtrack.json`, run
`node scripts/build-ba-soundtrack.mjs <blue-musphere-checkout>` with
[Blue Musphere revision 476ac24](https://github.com/Millennium-Robotics-Lab/blue-musphere/tree/476ac24e88abd9f2a11cde1a6230176002170455).
The script joins canonical recording IDs and titles in `public/atlas.json`
to the original audio hashes in `public/library.json`. It also preserves the original
filenames of unlisted clips from `src/downloads/ba/sources.json` so renamed
ambient sounds stay hidden. The snapshot includes only metadata. See the [upstream license](../public/vendor/blue-musphere/LICENSE).

## Inspect a local snapshot

After syncing the pinned JP or Global catalog, run `node scripts/inspect-ba.mjs jp`
or `node scripts/inspect-ba.mjs gl` from the repository root. Keep this Node
REPL open for related queries. It checks the SHA-256, authenticates and opens
the cached database once in memory. It writes no decoded database to disk.

```js
rows('ScenarioScript', 11000).length;
rows('ScenarioMode').filter((mode) => mode.Open && !mode.Hide).length;
Object.keys(schema.types);
```

Use the table name without the `Excel` suffix. Script queries require a group ID
and return all source rows in order, including any TeenMode variants. For
other queries the shell exposes the read-only sql.js `db`, `decodeRow` and the
region's bundled `schema`. Enter `.exit` to release the database.

To inspect another synced version, append both its cache filename from
`.cache/ba-sync/dynamic/` and the expected SHA-256 of the file contents.
The filename can be a hash of the download metadata. The shell uses bundled
keys and schemas only. Check schema compatibility before relying on results
from a newer database.

## Script provenance and coverage

### Main-story release order

`src/ba-main-releases.json` records the first Japanese release of each main-story
collection, with an official announcement URL for each date. `groupStoryEvents`
uses these dates for BA main-story sorting and display. Chapter releases can
interleave across volumes, so volume order is only used by the separate story-order
option. A chapter keeps its first release date when later episodes are added.

The current game database's `ScenarioMode.ExposedTime` is a scheduling gate and is
blank for most historical releases. It must not replace this release history.
Announcements can also schedule content after maintenance, so use the stated story
unlock date rather than the notice date or maintenance date. The catalog unit test
requires release coverage for every main-story collection in `scripts/ba-library.json`.

The Japanese script and character-name table come from BA Archive revision `4ddc9ee241f6028d724346acda190155dc98aaf6`. Background, BGM and transition tables use the same pinned source. This community script snapshot does not establish latest JP-server coverage. Asset provenance identifies the acquired JP build separately.

`import:ba` alone imports the script and uses visual assets when present. Without an asset manifest it prepares a labeled text-only episode. It caches source JSON under `.cache/ba-source/<revision>`, writes chapter/source/provenance under `public/private/ba-jp/11000`, and updates `src/generated/ba-stories.json`. Generated stories and game media are ignored by Git. Prepare them before building a fresh workspace.

All 229 source rows remain intact: 136 text passages, seven choice prompts and 86 command-only rows, plus a synthetic completion node. Scene steps account for every row exactly once. Five prompts have a single clickable response; two numbered prompts branch and rejoin without entering sibling responses. IDs use the group and zero-based row, such as `11000:190`. `[USERNAME]` defaults to `プレイヤー` in Japanese and `Sensei` in English. Live JP stories with verified Simplified Chinese use `玩家` as the player-name fallback.

The compiler rejects unknown commands/actions, unsupported flow and background effects, missing media, untranslated dialogue, unresolved speakers, orphan responses and broken scene alignment. Import tests additionally parse every original skeleton, verify referenced face animations and check every packaged byte against its manifest hash.

## Official English and language switching

`acquire:ba-english` verifies the original Nexon global `ExcelDB.db` for build
`1.93.454564`, SHA-256
`0ba93f542493a9ca8b9f98a4b13f4a912740b337940a264b43430b7046811391`.
The field layout comes from the published, exact-version
[BA-FlatData archive](https://github.com/beichen23333/BA-FlatData/blob/c4a07d3006ffde30b2a7857d8cc2614c9fa996ba/GL1.93.454564.zip),
whose SHA-256 is recorded in `scripts/ba-gl-schema-1.93.json`.
The downloader's existing authenticated SQLCipher reader decodes the database.
The application also verifies and decodes these same original bytes locally.
No Onlystory service or asset proxy is involved.

As of the pinned source's 2026-10-19 release gate, 1,519 of the 1,659 imported JP
chapters have complete, aligned official English, covering 110,713 text passages
and 8,177 choice prompts. The other 140 retain Japanese only. Of those, 113 groups
are absent from the global source, six are not visibly open in its mode/event
tables, two have different row counts, 17 have empty English dialogue, one has
different choice identifiers and one has a different narrative anchor. Every
withheld group and reason is listed in `ba-english-verification.json`.
This describes the pinned sources, not every live regional release.

The published global schema archive incorrectly narrows `ScenarioScriptExcel.GroupId`
to Int32. The pinned original's eight-byte field for group `83300100100` contains
little-endian `04a8126513000000`, which decodes as Int64 `83300100100`; Int32
truncates it to `1695721476`. The committed snapshot corrects that field to Int64
and records this evidence in `verifiedCorrections`. Its revised snapshot name
also separates the corrected decoded-source cache. The regression test runs the
actual whole-database exporter, including groups outside the imported library,
before checking the advertised English corpus.

Alignment requires the same scenario group, row count, row order and selection
group. Each row must retain its exact Korean narrative/choice anchor, or its
exact Japanese text with the same speaker and command/choice role. Regional
presentation waits and Japanese typo revisions can differ. Different branches,
missing dialogue and missing translated speakers fail the whole chapter's
English publication. Movies' command placeholders are not treated as dialogue.
Original Japanese source files and media remain unchanged.

The shared language selector changes dialogue, speaker names, choices, caption
text, locations, player-name fallback and dialogue wait positions. It pauses
playback and retains passage IDs, branch history, bookmarks and saved progress.
Audio remains Japanese. Translations are installed with the original-file recipe
and remain available offline. The shared global database is downloaded or supplied
once and its decoded, integrity-checked rows are reused across chapters.
Browsers can import `ExcelDB.global.db` alongside the Japanese originals, while
the desktop app downloads the pinned original directly.

`src/ba-localized-titles.json` contains verified English titles for 1,513 chapters
and English collection names for 103 collections, covering 1,546 imported
records. Main/club titles resolve official localization hashes; event titles use
official English title-card rows and collection localization keys. Missing titles
retain their original Japanese labels. These dictionaries also enter multilingual
catalog search.

`scripts/ba-localization.test.mjs` authenticates and decodes the actual global
database using the application's WebCrypto/SQL.js implementation, then checks every
advertised English passage, speaker, choice, scene-text row and unchanged JP
graph. `tests/ba-language.spec.ts` checks live switching, translated choice labels,
branch identity, screen captions and saved-passage English resume. The PWA
two-story folder-import test also switches Japanese/English after a cold offline
launch. Representative playback does not mean every chapter was played manually.
The [English browser verification record](ba-english-browser-verification.json)
records the focused browser run and its retained screenshot.

### Live English and folder imports

Global stores Japanese and English in the same script rows. After joining event
parts, discovery checks the complete chapter for readable English, speaker names
and matching choice IDs. The worker applies the verified fields to dialogue,
choices, quiz prompts and scene captions.

JP sync first pairs any cached Global scripts, then checks the bundled Nexon
catalog for remaining chapters. Match the group, continuation and offset, row
order, narrative anchors and branches before accepting a complete translation.
Store English text alongside the partitioned JP source rows and share the
Global character table. The JP graph, media URLs and save IDs stay intact.
No Global cards or media are added by this scan. A successful scan records
the Global version and root separately so an unchanged JP catalog can still
gain English when Global updates. A failed Global scan leaves JP usable and
can retry on the next sync. Folder imports and custom endpoints pair only
with locally available data.

Older Global catalogs are checked when their IndexedDB source rows load.
The reader can apply English in memory to an existing Japanese-only install
after checking the scene rows against the saved script. A changed row or
selection group leaves the installation in Japanese. Subsequent syncs
recheck incomplete translations without counting upgrades as new stories.

### Mainland Simplified Chinese on live JP stories

The bundled JP sync uses the official [蔚蓝档案](https://bluearchive-cn.com/)
3.0.2 [table manifest](https://static-hs.bluearchive-cn.com/prodm39/Manifest/TableBundles/202612101513/TableManifest)
snapshot pinned in `desktop/cn-snapshot.json`. The publisher identifies
`ExcelDB.db` by MD5 in the manifest and CDN path. Onlystory also checks the
160,763,904-byte file against its pinned SHA-256. The desktop extractor opens
the original SQLite file read-only. The library server serves the same verified
file to the browser's SQL.js reader. A newer CN release requires an updated pin
and a fresh alignment audit.

The [CN 3.0.2 field list](https://github.com/beichen23333/BA-FlatData/blob/9c200546c8f5e74263f1c43a84d59643ae92c2a0/CN3.0.2.zip)
labels localized fields `ScriptKr`, `NameKR` and `Localize.Kr`. The mainland
file contains Simplified Chinese directly in these slots. No Global Chinese
strings or script conversion are involved. The archive narrows scenario IDs
to 32 bits. Use 64-bit values as in JP. Group 84312101306 has bytes
`ba9164a113000000` and matches the SQLite group column.

Match each JP group and any joined continuation, including the exact split
offset. Check row count, narrative roles, speaker IDs, selection groups and
ordered choice keys. Extract only the localized text and names. Withhold the
whole translation for incomplete dialogue, unexpected branches, unresolved
speakers or untranslated Korean or Japanese text. The original JP controls,
scene assets, audio and passage IDs remain authoritative. The nine subtitle
cues for timeline 52000_01 use their original localization keys and timings.

Store matched rows with the JP source in IndexedDB and record the checked
CN version per recipe. Unchanged JP catalogs can gain Chinese independently
of English. Failed transfers leave the check pending. The worker installs
both translations together, and the reader can restore either missing
translation to a matching older download without replacing its files.
Global-only sync and folder discovery do not fetch a CN database.

For a reproducible check, run `npm run verify:ba-stories` with the cached JP
and Global databases. If the CN pin is cached under its SHA-256 or supplied
via `BA_CN_DATABASE`, the audit checks Chinese passages, choices and graph
identity and records coverage in `.cache/ba-audit/jp-compilation.json`.
The JP 1.73.459696 snapshot matched 2,676 of 3,248 chapters with mainland
table 202612101513, including 110 joined chapters. All 3,012 English matches
remained available. The separate JP audit database (SHA-256 starting
`1b8164dc`) matched 2,675 of 3,345 chapters. The CN source lacked a group for 445 chapters and the matcher withheld another 225.

## Optional Russian text

[Guayano420vibe’s contribution in #32](https://github.com/kriss-spy/onlystory/issues/32) targets JP main-story groups. [Onlystory’s Russian release](https://github.com/kriss-spy/onlystory/releases/tag/ba-ru-v1) hosts the corrected pack independently of the issue attachment. Version 1.0.0 contains 13 corrections. An import of the original ZIP receives the same corrections in memory. Project packs already include edits, so the reader leaves their text unchanged.

The app ships the URL, size and SHA-256 of 1.0.0 and the original ZIP’s size and SHA-256 in `desktop/ba-russian.json`. It only contacts GitHub for a requested download, update or verification of an unfamiliar ZIP. If release discovery fails, a fresh download uses 1.0.0. Updates keep the installed pack on failure. The desktop bridge and web runner’s same-origin `/api/ba/russian` endpoint accept a version only and independently verify the asset against GitHub release metadata. The client checks the ZIP again before replacing the cached bytes and digest together. Reopening a downloaded chapter verifies the local pack without a network request.

The reader matches the compiled Japanese passage IDs, rows, text, speakers, choice labels and branch targets against reviewed snapshots before applying Russian to a copy. Changed chapters retain the original languages. Seven event titles have no Russian dialogue. Translated lines, choices, name fallbacks and on-screen text share the existing playback path. The pack does not supply audio or separate movie subtitle tracks.

To verify a checkout, download the release ZIP to `release/Onlystory-BA-ru-1.0.0.zip`. To reproduce it instead, save the original attachment as `.cache/ba-ru.zip` and run `node scripts/package-ba-russian.mjs`. The builder verifies the input, records the contributor and corrected rows, and writes a deterministic ZIP and checksum file.

Run `node scripts/ba-russian-sources.mjs --check` with the pinned JP, Global and second JP audit snapshots cached. This runs the overlay on every covered chapter and checks graph identity. For a reviewed source update, recheck row meanings and branching against the original before adding its snapshot to the script. Run the script without `--check` to regenerate `src/playback/ba/russian-sources.json`, then run the check again. Keep both ZIPs out of source control.

For later text corrections, start from the last published pack, retain credit and provenance, update its manifest version and file checksums, and audit the new ZIP before publication. Add a new `Onlystory-BA-ru-1.x.y.zip` and matching checksum file to the existing `ba-ru-v1` release. Keep older assets unchanged and leave the latest app release selected. Readers discover the highest compatible uploaded version with a GitHub SHA-256 digest and a size up to 4 MiB. Changes to the reader format or supported JP snapshots need an app update.

## Catalog snapshots

Desktop and the library server share `src/downloads/ba/catalog-metadata.mjs`.
Yostar uses different identifiers for server-info files and patch directories.
Older server-info files can still return HTTP 200. Each bundled JP check reads
[Yostar's notice index](https://prod-noticeindex.bluearchiveyostar.com/prod/index.json)
and selects the published `Prod-Audit` override matching the Android major and
minor version. Only an official `prod-clientpatch.bluearchiveyostar.com` root
is accepted. A new root triggers a sync even within the same client version.

For 1.76 the app bundles the [official server-info URL](https://yostar-serverinfo.bluearchiveyostar.com/r99_76_okp0yx27l2ax06hqiz5w.json).
On a different release it checks the [public Android config mirror](https://ba.pokeguy.dev/com.YostarJP.BlueArchive/version.txt)
for the matching build and reads only its `GameMainConfig.json` server-info
pointer. The build number can differ from the minimum in Yostar's index.
A stale mirror or unpublished release leaves the snapshot labeled. All JP
catalogs, checksums and downloads still come from Yostar or pinned originals.

Bundled JP and Global syncs verify page 1 of `ExcelDB.db` against bundled
current and snapshot SQLCipher keys first, and only query the allowlisted
`ba.zmkimu.com/{region}` key pointer if Yostar or Nexon rotates the database
key in a newer client build. Custom endpoints and local folder imports never
query third-party key endpoints. Live JP discovery also supports the 1.76
`ScenarioModeExcel` layout (with `EchelonRecommendPresetId` at field 15) while
retaining the pinned 1.73 schema bytes for provenance.

HTTP 403 or 404 from JP discovery or the live table index can trigger the
pinned JP snapshot. If the pinned binary index is also unavailable, its saved
size and CRC allow a cached database to be reverified. Global can use its
pinned database metadata when the bundled version check fails. Both snapshots
also require the schema's SHA-256. Custom endpoints bypass bundled discovery
and snapshot substitution on both platforms.

**Downloads → Storage** distinguishes an unavailable version from a known
version with an inaccessible catalog. Each sync retries live discovery.
Unchanged versions and roots skip the database transfer. A failed integrity
check or import leaves the saved version and stories intact.

## Download verification and repair

For the bundled Global snapshot, Nexon lists both preload and on-demand
files in the release root's `resource-data.json`. The importer checks the
manifest's game ID and ExcelDB size and digest before planning a chapter.
The desktop downloader verifies Nexon's byte counts and MD5 checksums over
HTTPS, restricts those checksums and redirects to the Nexon CDN, and records
SHA-256 for the verified files. The worker reads Global Unity bundles as
individual files. JP continues to use the members of its patch ZIPs.

Pinned recipes and live chapters share the transfer queue and the extraction
worker. Two chapters can be in flight through commit, with at most eight
concurrent original-file requests. Canceling a chapter releases its subscriptions.
Already-started desktop requests may finish and populate the verified disk cache.

Original transfers end at 60%. The queue then shows whether a chapter is
waiting for extraction, waiting for library access or checking shared media.
If the extraction worker sends no activity for five minutes, the importer
terminates it, attempts to roll back its writes and releases the slot for
the next chapter. Retry uses verified originals. To exercise three concurrent
requests and reopen them offline, prepare the desktop build and run
`npm run verify:ba-downloads -- --region=jp --groups=3701,3702,3703`.
See [desktop verification](standalone-app.md#blue-archive-release-coverage)
for local media configuration.

Some live chapters have a movie with a separate Ogg soundtrack. When the
movie was installed without its audio, open the chapter's download page in
the desktop app. Under **Movie soundtracks**, choose all the listed original
Ogg files together. The app downloads the story again and combines each
matching track with its movie locally. It does not upload the selected files.
The importer checks each selected file's content hash before reuse, so a
different recording with the same name and length cannot reuse stale video.
Keep the originals for future repairs. This option does not replace missing
background music or Unity scene assets.

Decagrammaton Chapter 1 references separate intro and verse files for Theme 48
(BGM IDs 1201 and 1202). A missing catalog entry or unavailable file (HTTP
403, 404 or 410, or no matching local original) records a warning for each
affected cue. Playback stops the previous track at that row and continues
silently until the next available cue. A verified copy takes precedence.
Checksum failures, cancellation and unrelated transfer errors still stop the
import.

An online import must resolve required backgrounds and music and produce every
planned output and model. The worker checks media references before publishing
the scene. The installer then compares the saved chapter and scene, their media
inventory and the stored file sizes before marking the story downloaded.
A local folder can intentionally contain only some assets. Such imports record
diagnostics and omit unavailable cues.

At startup the reader checks existing installations, including older live
downloads that recorded failed transfers. On desktop it queues repairs for
incomplete stories with an available online source. Offline repairs wait for
connectivity. A failed repair can be retried manually or on the next launch.
Canceling the repair clears its automatic retry flag. User-supplied folders
still require the original files. Repair keeps reading progress and bookmarks.

## Daily live reader check

The JP compatibility workflow runs the database audit and a Chromium smoke test
before applying catalog updates. To reproduce it on Linux, install Playwright
Chromium with `npx playwright install --with-deps chromium` and run
`xvfb-run -a npm run check:ba-compat -- --reader`.

The smoke test discovers event openings from the current JP database and plans
both the newest dated event and the Start Your Engines! prologue (group 10058005) against the current media and bundle catalogs. It checks paths and
references for the reported BGM 242 regression. It downloads only the prologue
backgrounds, verifies size and CRC, imports the chapter through the local
folder worker, then reloads the reader with network media blocked. Audio and
character packs are checked by reference only. Failures block automatic
updates and appear in the compatibility tracking issue.

## Live collections

Scripts without a matching story or event record remain available under
**Story type → Unclassified**, in searches and through existing links. This
keeps numbered script groups out of the default collection list and event
filter. Recognized Decagrammaton chapters still appear under Main story.
The reader applies the same classification to previously synced libraries.

The catalog also bundles the JP 1.76 lobby backgrounds and title logos for live
events 864–866. Their source packs, texture names and hashes are recorded in
`src/cover-art.json`. The corresponding thumbnails can ship independently of
the pinned story snapshot.

For older and partial catalogs, `src/ba-live-events.json` maps those same
events to the exact scenario groups from JP 1.76 ExcelDB (SHA-256
`1b8164dc433b73243d2b55dc1909a86f41b94f4efd0607816c08f74e1ea73d10`).
It uses EventContentScenario membership, EventContentSeason opening dates,
localized event names and Japanese script title cards. Untitled continuations
use the preceding title with `（続き）` when the original rows are unavailable
for joining. These labels preserve saved URLs. JP dates only fill missing JP
dates, and unmapped scripts retain their existing classification.

## Live chapter identity

Live discovery estimates the number of passages from text rows. The imported
chapter supplies the actual entry and passage count because opening commands
can precede dialogue and compilation adds an ending. The reader still checks
chapter identity, graph integrity and scene alignment. Pinned chapters must
also match their exact catalog count and entry.

Live JP files use `/private/ba-live/{group}/` and Global files use
`/private/ba-gl/{group}/`. Earlier Global discoveries reused JP paths and
wrote JP IDs. Existing Global catalog entries move to the separate paths on
load. If a previously downloaded Global story is unavailable, remove that
story download and import it again. Reading progress is retained.

## Characters in newly discovered chapters

Live imports match each script actor to a character prefab and look up its Spine
model in the patch catalog. Desktop downloads verify the enclosing ZIP against
the catalog size and CRC. Folder imports accept original ZIPs and loose Unity
bundles. When the official JP catalog is unavailable, Onlystory can reuse
verified packs from the bundled recipes for the same resource root.

The worker reads the skeleton, atlas and every referenced texture before saving
a model. If a model is incomplete, the importer records a diagnostic and keeps
the dialogue readable. A missing background leaves the previous one in place.
Chapters imported before this fix need a fresh import to gain character files.

## Importing local voice clips

Open **Settings → Audio → Blue Archive voices** in the BA catalog or reader.
Choose **Import voice clips** and select one or more MP3, Ogg or WAV files.
Use the numeric scenario group and zero-based script row from each passage ID.
For example, a reader link with `line=11000%3A4` identifies `11000:4`, so the
clip filename is `11000_4.wav`. The reader settings show an example using the
current passage. Use the original row in `ScenarioScriptExcel`, including
command rows in the count. The passage number shown by the progress bar can
differ. Match your recordings to the version of the script you are reading.

Original dialogue voices take priority. Imported audio plays on unvoiced text
passages in any text language, including in text layout. It uses the existing
voice volume and **Wait for voice before auto advance** controls. Choice prompts,
movies and automatic command steps do not use imported clips. A missing or
undecodable clip leaves the passage readable. Onlystory does not supply or
generate recordings.

You can import clips before downloading a story. A selection containing duplicate
passage IDs, empty files or malformed names is rejected as a whole. Reimport a
passage to replace its clip. The local clip count includes clips for stories you
have yet to install. Audio is stored in IndexedDB on this device, outside story
downloads and progress backups. Keep the original files. **Remove voices**
clears all imported recordings after confirmation.

## Playback and verification

The BA player handles scene fades/crossfades, source waits, camera movement, character entrances/exits, highlighting, expressions, blinking, greetings, movement, emotions, communication portraits, screen captions and location text. Command-only rows run before their next readable passage. Finish scene skips waits; seeking reconstructs only the selected branch and cancels obsolete scene/audio work. BGM honors source volume and loop points. Voice uses the shared voice controls; music and sound effects have independent volume controls. Browser autoplay restrictions expose an audio-enable button.

Browser checks exercise animated characters, real voice decoding/progression, active music, source captions, branches, transient shot effects, original textures, missing-texture recovery and downloaded visual/audio playback with BA requests blocked. Text-reader checks cover choices, completion, bookmarks, progress, reload, fast-forward and 320 by 700 layout. A scene failure offers retry or a working text fallback.

Unity particle simulation, hologram shaders and movement easing are approximated in browser code using original art. They have not been matched frame by frame against game footage. The entire small prologue model/background set loads before the scene begins, about 2.5 seconds in the measured warm local run; slower devices can take longer. The original scene checks covered cached media in an open application. The separate [standalone verification](standalone-verification.json) records original-file imports and cold offline application launches.

## Full-resolution character textures

`scripts/ba_character_textures.py --apply`, run with the downloader's Python environment, checks the pinned Windows catalog for larger versions of installed story-character textures. `acquire:ba` runs this after media packaging. The catalog SHA-256 is pinned in `scripts/ba-character-textures.json`; downloaded packs must match the official byte sizes and CRCs. An upgrade requires a byte-identical atlas, all required pages, matching aspect ratios, and no smaller pages. Skeletons, expressions, animations, and authored close-ups keep their existing data.

The Android package can contain a 1024 × 1024 image with a 2048 × 2048 atlas declaration. Inspect decoded image dimensions when auditing resolution. Shiroko's matching Windows image is actually 2048 × 2048. Older community exports checked during this audit had a 1024 × 1024 atlas and smaller face regions.

Accepted textures are published under `characters-hd/`, with distinct URLs so cached Android images cannot shadow them. Publication reimports all installed chapters to refresh scene revision URLs as well as asset inventories and download lists. This prevents an older cached scene from selecting the Android texture. `--apply-only` resumes publication from the verified export index. `textureSource` records the Windows catalog, pack, and members; the decoded export cache records each PNG's dimensions and SHA-256. Media packaging reuses these verified exports on subsequent imports. Models without a compatible larger texture keep their current art.

## Event stories

The catalog includes all 57 standard JP event collections in pinned build `1.73.459696`: 978 chapters, 132,712 source rows and 73,101 Japanese text rows, dated 2021-02-25 through 2026-09-23. It selects every event whose season row is displayed and whose scenario groups are complete in this build, and excludes five non-standard collections with no standalone scenario set of their own — the rhythm minigame `807`, the shortcut collection `70000`, the seasonal meetups `80000`/`80001` and the hidden, non-displayed season `811` — plus `50822`, the main-story re-release alias that republishes `822` under the same name and groups. Titles, chapter order and dates come from the acquired database.

The chapters share 3,616 media files (1,679,831,077 bytes) rather than copying them per chapter. The package holds original backgrounds, CGs, animated Spine characters and expressions, music, sound effects and opening movies converted to H.264/AAC. These event rows contain no regular dialogue voice references.

`scripts/ba-event-source.py` downloads the official `ExcelDB.db`, checks its SHA-256, and decodes the required tables with the committed version-specific schema snapshot. The database hash is `0ceb1d1a0f118febb172c1a6e45d4cc7711b1fc4bb8718df035cf99a7825f159`. A separate fresh source workspace reproduced the original exports byte for byte. That check used the preserved catalog; it does not prove a completely empty-cache catalog bootstrap. A new game version requires a verified schema update. `scripts/ba-jp-schema-1.73.json` and `scripts/ba-jp-main-schema-1.73.json` are pinned snapshots whose bytes feed provenance hashes, and `scripts/ba-library.json` is regenerated by the importers; Prettier excludes all three.

The asset planner checks sizes and official CRCs before extraction. Packaging stages shared files and rejects path/content collisions. Import verifies the chapter graph and scene coverage, original skeletons, expression compatibility, and every packaged file hash. Nested choices, command-only responses, title cards, popups, horizontal wipes and opening movies use their original source commands. Browser checks cover representative events, real branches, movies and cached offline playback.

NPC models without face banks use their original idle/setup pose. Expression names resolve case-insensitively, including Cherino's `S2_XX` animations. Some authored cues request faces, emoji labels or actor effects absent from the shipped package; each is registered in `src/playback/ba/expression-gaps.json`, `emotion-gaps.json` or `source-gaps.json`, and playback keeps the preceding expression or omits only the unresolved cue with a diagnostic warning. `scripts/ba-expression-audit.mjs` enumerates the face cues a group selection needs declared, so a new event batch can be repaired in one pass instead of one failure at a time. Undeclared expression, emotion or effect references still fail import.

Love, shining, sand, focus-line and firework effects use browser animation with original textures where available. Their motion and BGOff treatment have not been matched frame by frame against game footage. `scripts/ba-catalog-art.py` discovers the newest official event-content packs from the catalog and exports the original title logo and lobby background for every imported event collection, plus the school emblems used by catalog filtering. Events that reuse another event's lobby art, or an interactive event with no lobby image, follow the official `MainBgImagePath` (or its shop fallback); the resolved source path is recorded per image.

UnderFire uses a transparent nine-frame smoke sheet, three ground-impact shapes and a streak from the pinned community renderer asset mapping. Their CDN source URLs and SHA-256 hashes are recorded separately in asset provenance; these five reference textures are not covered by the official catalog CRCs. Browser playback places short, staggered bursts at floor level and clears them on completion or seeking. Existing black-background additive textures convert brightness into alpha before composition.

The UnderFire cue also triggers `UI_FX_BG_UnderFire`, a 2.152-second clip recovered from the CRC-verified official prologue audio bundle. It is predecoded before playback, uses the sound-effects volume bus, and is suppressed during seeking/fast-forward. Finishing the scene stops the effect audio without restarting BGM.

The BA catalog supports school filtering, combined with story category and title search. School badges describe featured institutions, not every speaker: main-story collections are curated from their official volume/chapter setting, the earliest event collections are hand-curated, and later event collections are derived by `scripts/ba-event-catalog.py` from the official character-bonus (pickup) roster, keeping the schools that supply at least 20% of it. Boss-raid style events with no pickup roster carry no school. Associations and supporting roster rows are recorded in `src/ba-catalog.json`. Catalog covers layer the original JP event title logo over its lobby background for every imported event collection; school emblems use the official school-icon textures. `scripts/ba-catalog-art.py` discovers the official event-content packs, verifies their catalog size/CRC and exports the banners, backgrounds and emblems (57 covers, 57 backgrounds and 13 emblems). Per-image sources, hashes and dimensions are preserved in `public/private/ba-jp/catalog/art.json`; `--verify-only` checks the local exports without network access. The main acquisition wrapper includes the catalog-label and catalog-art steps for event imports. The catalog uses bounded WebP thumbnails from the committed `public/catalog-art/` bundle; full-size originals remain under `public/private/ba-jp/catalog/`. The artwork bundle is included in desktop/web packages and the offline app shell. BA rows are taller than other games to fit the school badges. See [catalog artwork bundling](catalog-art-bundle.md) for regeneration and integrity checks.

## Main-story import

The pinned official database exposes 480 eligible Main/Prologue modes, covering 613 distinct scenario groups in 26 collections. The importer adds 612 groups while preserving the original voiced 11000 prologue. Together with the 68 Club group stories and the 978 event chapters, the library contains 1,659 segments. Both main-story parts, Part 1 volumes 1–6 and Final, and Part 2 volumes 0–2 are included. The latest exposure time in this snapshot is 2026-08-19; this is completeness for the pinned build, not a claim about the live JP server.

`scripts/ba-main-source.py` verifies the same official database hash, uses the committed `ba-jp-main-schema-1.73.json`, and resolves volume, chapter and episode titles from official localization keys. It retains front and back scenario groups in source order and retains a full main-story selection of 103,357 rows, including 55,323 Japanese text rows. Two hidden legacy modes are excluded because their groups are already represented by the visible prologue modes. Empty exposure dates remain empty. Coverage and per-group provenance are stored under `.cache/ba-main-source`; source bytes are preserved alongside each chapter. A fresh source workspace reproduced the exports byte for byte.

Main-story media includes animated Spine backgrounds and separate movie soundtracks, converted to browser-compatible H.264/AAC. Original mask prefab aliases select the verified native `Mask_01` skin. Shared decoded-media reuse avoids extracting the same model or sound for hundreds of chapters. Publication checks shared URL/content collisions and normalizes case-sensitive paths for Linux hosting.

Arona and Plana fingertip interactions wait for the authored touch region. Source caption modes, markup, wait markers and next-episode cards are retained. A small, explicit source-corrections registry repairs verified speaker/delimiter typos in memory; the downloaded JSON remains unchanged. Missing authored expressions retain the preceding face only for individually registered source cues, with diagnostics.

The dynamic reader can [play local cutscene recordings and recover original subtitles](ba-cutscenes.md). In the pinned main-story import, seven `#timelineNS` cues in five segments reference native Unity 3D scenes, with custom shaders, cameras, particle systems and animated meshes. The browser does not execute those scenes. Each cue is retained as a visible unavailable barrier with a Continue story button; normal advance and Finish scene cannot silently skip it. The asset manifest records the verified original bundle/member references. This is a readable main-story import with declared presentation limits, not a complete Unity cutscene player.

`src/playback/ba/source-gaps.json` holds 78 scoped gaps across the main-story, group and event imports: 58 missing Japanese text cells, 9 absent character aliases, 5 background IDs, 3 background-effect IDs, 2 sound keys and 1 actor effect. Exact group/row/field/value entries permit only these known gaps: keep the authored row and omit the unresolved cue, then display a notice. New unknown references still fail import. Native combat, weather, flash, grain, scrolling and eyelid effects use browser compositions with original art and recorded native layer placement; shader geometry and emitter timing are approximations. Some native background-effect AudioSource clip references remain unresolved.

`ba-main-library.test.mjs` checks every main chapter's graph, exact source-row accounting, packaged hashes, original skeletons, animation/skin references, declared gaps and cutscene barriers. Browser checks cover representative scenes across all 26 collections, numeric movie cues, fingertip interactions, timeline acknowledgement, and dialogue wait markers. The scene suite checks cached media in an open application; the [standalone checks](standalone-verification.json) cover representative imports and cold offline launches.

## Club group stories

The pinned official database exposes all 68 visible, open Club group-story modes across 27 club volumes. Each mode owns one front scenario group in this build. The collection retains 9,310 source rows, including 5,957 Japanese text rows and 44 selection-group rows. These group stories contain no regular dialogue voices, movies or timeline scenes in the pinned package, so the reader uses original backgrounds, Spine characters, music where authored, sound effects and browser-composed effects.

`scripts/ba-group-source.py` verifies the same official database hash and committed 1.73 schema as the main-story import. It resolves titles from `Sub_Volume_Title_{volume}`, `Sub_Chapter_Title_{volume}_{chapter}` and `Sub_Episode_Title_{volume}_{chapter}_{episode}`, writes exported sources under `.cache/ba-group-source`, and merges 68 definitions into `scripts/ba-library.json` with `--merge-library`. `ba-group-library.test.mjs` checks every group-story graph, exact source-row accounting, packaged hashes, original skeletons and expression references.

`scripts/ba-group-catalog.py` uses the official `EmblemDBSchema` `GroupStory` category to assign each of the 27 club collections to its featured school and writes the school badges used by catalog filtering. Each collection cover uses a distinct representative original story background from its packaged media. Run `npm run catalog:ba-groups` to republish the label and cover metadata after a group-story import.

Two scoped source gaps and two expression gaps are declared rather than invented: group `2901` row 162 has no authored Japanese text, group `2404` row 157 references an absent off-screen character alias, group `2502` row 53 requests a face absent from the shipped skeleton, and group `3401` row 122 requests another absent face. The reader keeps the preceding expression for each missing face and continues the surrounding story.

## Browser movie conversion check

The [browser verification record](ba-browser-movie-verification.json) covers the complete original 59-second `212000_MV` movie and its separate soundtrack. The production static app imported verified originals with browser FFmpeg, produced a 1280 × 720 H.264/AAC movie, then opened it in a new offline window and sought near its end with decoded video and audio. No prepared chapter or media was seeded, no native bridge was present, and no private backend served content. The record includes the measured import time and exact tested build. This is representative evidence for one complete movie; longer movies and other browsers have not been timed by this check.
