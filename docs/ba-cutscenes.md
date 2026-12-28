# Blue Archive Unity cutscenes

## Playing a recording

Desktop downloads for a story with a `#timelineNS` command list the exact MP4 filenames under **Cutscene recordings**. Select recordings you are authorized to use and include any separate movie Ogg files in the same selection. On the web, add the same files to the local original media import. Select all required supplements together on each import. Use one copy per filename and the correct region for the episode.

A recording should start at the first frame and include the scene's voices and effects. Leave out background music already played by the story script. The importer checks the exact filename, converts the video locally, hashes the output and stores it in the episode's offline inventory. It cannot authenticate the content of a user recording. The reader waits for the video to end and offers standard playback controls. Reduced motion leaves the recording paused until Play. A missing recording keeps the playback warning and the explicit **Continue story** step. A recording of the interactive event still warns that touch and slide input are unavailable.

The first 52000 scene includes nine original subtitle cues. Sync the catalog and reimport the chapter to pick up these captions. With no recording, expand **Cutscene subtitles** at the notice. With a recording, use the video subtitle controls. The reader uses English when selected and available for the complete track, otherwise Japanese. Other scenes have no verified caption track here.

## Evidence from the 341-story rerun

The two verification logs and the CSV agree on 14 IDs and 18 cue occurrences. Row indexes are zero-based. The file stem after `ScCutScene/` is the original prefab name. Times are the last active root Timeline clip end in seconds, rounded for reference. Interactive waits and captures can vary. The player uses the recording's own end event.

| JP and Global story group | Additional Global group | Row | Local recording            | Root end |
| ------------------------- | ----------------------- | --: | -------------------------- | -------: |
| 13280                     |                         |   2 | ScCutScene_13000_01.mp4    |   35.000 |
| 13280                     |                         |  35 | ScCutScene_13000_02.mp4    |   32.167 |
| 13290                     |                         |  71 | ScCutScene_13000_03.mp4    |   43.133 |
| 13320                     |                         | 229 | ScCutScene_13000_04.mp4    |   11.433 |
| 13330                     |                         | 143 | ScCutScene_13000_05.mp4    |   18.000 |
| 52270                     | 61 at row 0             |  72 | ScCutScene_52000_01.mp4    |   78.267 |
| 52270                     | 62 at row 0             | 151 | ScCutScene_52000_03.mp4    |   58.800 |
| 10052155                  |                         |   2 | ScCutScene_90002000_02.mp4 |   88.536 |

Both versions of 13290 separately require the local `Scenario/Main/13000_SC_Sound.ogg` soundtrack for the scripted movie. Neither that movie nor an ending movie supplies the Timeline visuals.

## Native data and remaining work

The JP snapshot under `r96_nvji95owgkbcxlmkb8mi` lists the Timeline members in `FullPatch_076.zip` and `FullPatch_077.zip`, with the addressable prefab bundles in `FullPatch_131.zip`. The Global manifest under `14458de2094747e5` lists three `sccutscene-_mxload-*` bundles and per-scene `assets-_mx-prodresources-sccutscene_*-_mxdependency-*` bundles. Inspection used individual ZIP members with ZIP CRC and size checks for JP, and manifest MD5 checks for Global. Neither media catalog lists a matching recording. No game media is included here.

To reproduce the timing check with UnityPy, inspect the addressable `.prefab` and its PlayableDirector's `m_PlayableAsset` file and path IDs. In the corresponding Timeline bundle read the root `.playable` MonoBehaviour, follow `m_Tracks` and `m_Children`, skip muted tracks and take the maximum `m_Start + m_Duration` of their clips. Avoid selecting a similarly named draft or nested timeline. For 52000_01 the first root clip starts at zero, plays at unit speed and ends at 47.267 s. The nested `ScCutScene_52000_01_01_Original` Playable Track binds `TimelineCaptionController.captionLocalizeKey` entries ending in 001 through 009. Both regions have identical boundaries and the corresponding `LocalizeDBSchema` rows. The second root clip refers to 52000_02 assets, so a filename-only dependency scan misses part of this sequence.

Full native playback still requires a compatible Unity runtime or an implementation of the game's Timeline controllers, including cross-bundle object references, nested directors, skeletal animation and camera curves, custom materials and postprocessing, particles, audio and voice scheduling. For example, the 90002000_02 Global dependency prefab bundle contains 2,949 particle systems and 44 skinned mesh renderers. The root timeline also has six interaction clips and progress and vibration tracks. A renderer must reproduce their input and timing semantics. Asset bundles provide serialized fields and script references, with no executable game controller implementations in the inspected files. Faithful verification needs reference captures from a compatible client, including the interactive sequence. There were no matching recordings in the local inputs for this audit.
