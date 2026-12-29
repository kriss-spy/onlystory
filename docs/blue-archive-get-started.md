# Get started with Blue Archive

Use the [desktop release](https://github.com/kriss-spy/onlystory/releases/latest) for direct downloads. Story files are downloaded separately from the app and prepared on your device. No game account is needed.

[Watch the demo on YouTube](https://youtu.be/5lmKZqsqZWI) for a walkthrough of downloading the first Abydos collection and opening its first story.

## Choose a collection

1. Open Onlystory and choose **Blue Archive**.
2. Set the category to **Main story** and the sort order to **Source order**.
3. Start with the **Prologue** if you are new to the story. The first Abydos chapter is the collection immediately after it.

Each collection contains several individually readable stories. School filters and search help you find other collections. Event stories can spoil later main stories, so choose stories you have reached in your own game.

## Follow a reading route

Open **Reading routes** in the Blue Archive catalog. Choose **Main story + linked events** for the main chapters and their event breaks, or **Community chronology** for a longer order with selected events and group stories. Search for **Vol F** or **Decagrammaton** to jump to a volume. Open any section and choose a story.

Next, fast-forward and auto reading follow your chosen route across collections. The reader pauses if you need to download the next story. If a story is missing from the catalog, use **Downloads → Storage** to sync or import Blue Archive. To read a single collection in its usual order, open it directly from the catalog.

## Download a whole collection

1. Click **Download** on a collection. Choose **Download remaining** if you already have some stories.
2. Open **Downloads → Queue** to follow progress. Keep Onlystory open until the stories show **Downloaded**.
3. Open the collection and choose its first story to read.

To download and read just one story, open it and choose **Download & Read**. For a batch, choose **Select**, tick the collections or stories you want, then click **Download** with the selected count.

The first download can be much larger than the installed story. Several stories depend on the same original asset packs and story databases. Onlystory downloads, checks and converts these files locally, then reuses shared files for later stories. Preparation can continue after the network transfer finishes.

You can browse other collections while downloads run. If you quit before a queue finishes, select the unfinished stories again next time; complete verified files can be reused. Once a story is installed, you can reopen it offline.

## Choose your language

Use the **Reading language** selector at the bottom of the reader to choose Japanese, English, **简体中文** (Simplified Chinese) or **Русский** (Russian) where available. Switching keeps your current passage and Japanese voices. If a chapter lacks your preferred translation, it opens in Japanese. The next matching chapter uses your preference again.

The **EN** badge on a collection or story indicates verified official global English text. A collection can have English for only some of its stories. The reader lists the available languages for each story. Catalog titles have separate language settings.

These settings are independent:

| Setting          | Where               | Changes                                              |
| ---------------- | ------------------- | ---------------------------------------------------- |
| Reading language | Reader toolbar      | Story dialogue and choices                           |
| App language     | Settings → Language | App menus, buttons and help                          |
| Catalog language | Settings → Language | Collection and story titles where translations exist |

**Sync Blue Archive** automatically checks JP stories for official Global English and mainland Simplified Chinese (蔚蓝档案) translations. The next successful JP sync also updates matching downloads for offline reading. It keeps your progress and existing media.

### Russian fan translation

From the Blue Archive catalog or reader, open **Settings → Language → Русский** and choose **Download Russian** (about 2 MiB). This installs [Guayano420vibe’s fan translation](https://github.com/kriss-spy/onlystory/issues/32) for the JP main story with Onlystory’s corrections and selects Russian dialogue. Choose **Update Russian translation** to get later corrections without updating the app.

For a manual install or static web hosting, save the `Onlystory-BA-ru` ZIP from [Onlystory’s Russian pack release](https://github.com/kriss-spy/onlystory/releases/tag/ba-ru-v1) and choose **Import ZIP**. Leave it zipped. Version 1.0.0 and the original issue ZIP can be imported offline. Later versions need a connection to verify the first import.

The pack works offline with downloaded stories. **R** switches to Russian in supported chapters. To also translate titles, select **Русский** under **Catalog language**. The pack leaves app menus, voices and progress unchanged. **Remove Russian translation** deletes the local pack without deleting any chapters.

## Set up the reader

Open **Settings** from the BA catalog, or **Reader settings** while reading. **Light**, **Dark** and **System** apply across games. Blue Archive keeps its own game theme and dialogue opacity.

For the look used in the demo, open **Appearance** and choose:

- **Appearance:** Dark.
- **Game theme:** BA.
- **Dialogue opacity:** 20%.

Under **Reading**, adjust dialogue size, text speed and auto reading delay. Under **Audio**, adjust voice, music and sound-effect levels. Preferences save on this device.

## Read and move around

- Click or tap the scene, press **Space**, or use **Next passage** to advance. Choose a response when one appears.
- Use the **progress bar** above the toolbar to seek along your selected story route. Dots mark choice points. Navigation past an unanswered choice stays locked until you answer it.
- Open **Chapters** to move between stories in the collection.
- Open **History** to search dialogue and return to a passage.
- Use **Bookmark passage** to mark a passage, or **Save points** to keep a named reading state you can restore later. Your current progress also saves automatically.
- Use **Auto reading** for automatic advance, **Fast-forward** to move quickly, and **Hide controls** or **Maximize reader** for more scene space.

Open **Commands & shortcuts** for the available keyboard controls. Common shortcuts include **A** for auto reading, **F** for fast-forward, **B** for a bookmark and **Ctrl+H** for history.

Some original native 3D cutscenes cannot play in the reader. When a notice offers **Continue story**, use it to move to the next supported passage.

## Using the browser version

Open **Downloads → Storage → Sync Blue Archive** to discover new stories in the desktop app or a browser connected to an Onlystory library server. A static web host cannot sync the Blue Archive catalog. Use **Import BA local folder** on the same screen to discover stories from your own files.

The first JP sync transfers about 710 MB including the Global and mainland databases. Existing JP libraries with English need about 161 MB for the first Chinese check. A Global-only sync transfers about 330 MB. If either translation source is unavailable, JP sync still works and retries the missing source on a later check. If the publisher’s version service is unavailable, the server can use the matching verified database for the bundled schema. A version marked **snapshot** may omit recent releases. After the first sync, automatic startup checks can skip an unchanged database. **Sync Blue Archive** and **Check for updates** rescan it to restore missing listings. If the database is no longer cached, the app may download it again.

Catalog sync adds story listings. Playing a pinned story in the browser requires you to download the listed original files yourself, then select those files or their folder for import. The desktop app fetches them directly. Both prepare stories locally, but their downloaded libraries are separate.

Follow [web setup and BA file imports](standalone-app.md#using-the-web-app) for the browser workflow. For development tools and local-library preparation, see the [asset setup guide](asset-setup-for-agents.md#blue-archive).
