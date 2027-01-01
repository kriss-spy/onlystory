# Onlystory

Read stories from **Blue Archive**, **Project SEKAI** and **Girls' Frontline 1 & 2** offline. Follow the original scenes, music and choices, then pick up where you left off.

[**Download Onlystory**](#download) · [Blue Archive quick start](docs/blue-archive-get-started.md) · [Watch the demo](https://youtu.be/5lmKZqsqZWI) · [Release notes](https://github.com/kriss-spy/onlystory/releases/latest)

![Blue Archive prologue with Japanese dialogue, the chapter list and a link to the track Connected Sky](docs/screenshots/blue-archive-reader.png)

## Download

| Platform    | Download                                                                                                          | How to start                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Windows x64 | [Portable .exe](https://github.com/kriss-spy/onlystory/releases/download/v0.4.6/Onlystory-0.4.6-portable-x64.exe) | Run the file directly.                                          |
| Windows x64 | [Installer .exe](https://github.com/kriss-spy/onlystory/releases/download/v0.4.6/Onlystory-0.4.6-Setup-x64.exe)   | Install, then open Onlystory.                                   |
| Linux x64   | [tar.gz](https://github.com/kriss-spy/onlystory/releases/download/v0.4.6/Onlystory-0.4.6-linux-x64.tar.gz)        | Extract, then run `./onlystory-desktop`.                        |
| Web         | [Web app .zip](https://github.com/kriss-spy/onlystory/releases/latest/download/Onlystory-web.zip)                 | Extract, then run `node serve.mjs` with Node.js 22.12 or newer. |

**Android preview** · [Build the APK and read offline](docs/android.md).

Windows builds are unsigned. Linux requires a graphical desktop and Electron's system libraries. [SHA-256 checksums](https://github.com/kriss-spy/onlystory/releases/download/v0.4.6/Onlystory-0.4.6-SHA256SUMS.txt) · [Web setup guide](docs/standalone-app.md#using-the-web-app)

Already installed? Open **Settings → Library → App installation → Check for updates**, then choose **Download update**. If your version lacks that option, close Onlystory and install the new version under the same OS account to keep your library and progress.

## Get started

1. Choose a game. Onlystory opens your last game by default. You can pin a favorite in **Settings → Library**.
2. Open a story and choose **Download & Read**, or select **Download** on a whole collection. Follow progress in **Downloads → Queue**.
3. Once a story is installed, you can read it offline. Onlystory saves your progress automatically.

The desktop app downloads **Blue Archive**, **Project SEKAI** and **Girls' Frontline** stories directly. The web app downloads Project SEKAI and Girls' Frontline stories and supports [importing Blue Archive files](docs/blue-archive-get-started.md#using-the-browser-version). **Girls' Frontline 2** requires a prepared local library.

## Screenshots

### Browse the catalog

Search for a collection, filter by school or sort by release order. The **JP**, **CN** and **EN** badges show which dialogue languages are available.

Onlystory checks for new stories on startup. In **Downloads → Storage**, use a game’s sync button to restore missing catalog entries. **Check for updates** rescans all supported games. Both actions check for missing stories even when the catalog version is unchanged. Download removed media separately.

**BA snapshot** means the reader is using a saved Blue Archive catalog that may lack recent stories. You can retry with **Sync Blue Archive** on desktop or in a browser connected to an Onlystory library server.

| Event stories in dark mode                                                                                                                                | Group stories in light mode                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [![Blue Archive catalog with school filters and collection covers](docs/screenshots/blue-archive-catalog.png)](docs/screenshots/blue-archive-catalog.png) | [![Blue Archive group stories in light mode](docs/screenshots/blue-archive-groups.png)](docs/screenshots/blue-archive-groups.png) |

### Follow a reading route

In Blue Archive, open **Reading routes**. Choose **Main story + linked events** to see where events fit between chapters, or **Community chronology** for a longer route that includes group stories.

![Blue Archive reading routes with chapter progress and linked events](docs/screenshots/blue-archive-routes.png)

### Customize the reader

Press **Ctrl+K** or **Cmd+K** and type `light` or `language` to change settings without leaving the story. Light, Dark and System apply across games. Each game keeps its own color palette and dialogue opacity.

| Commands and shortcuts                                                                                                                                             | Appearance settings                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Command palette over a story with shortcuts for chapters, history and checkpoints](docs/screenshots/command-palette.png)](docs/screenshots/command-palette.png) | [![Project SEKAI settings showing System appearance, the PJSK theme and 75% dialogue opacity](docs/screenshots/appearance.png)](docs/screenshots/appearance.png) |

## Reading and listening

- Switch dialogue languages without losing your place. Menu language and catalog titles have separate settings.
- Choose **Reading desk** to keep dialogue and response choices below the scene. Adjust text size, reading speed and audio levels in Settings.
- Use auto reading or fast-forward, or seek along the progress bar. Unanswered choices pause playback.
- Bookmark passages, search dialogue history or create named save points to revisit a branch.
- In Blue Archive, select the current track title to open it on **Blue Musphere**. Import personal voice clips under **Settings → Audio**.

## Development

Requires Node.js 22.12 or newer.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:4173>. Run `npm run check` before committing.

### Read the host library from an iPad through Tailscale

Use the optimized build for remote reading. The development server includes large
debugging files and takes much longer to load over the network.

```sh
npm run serve:library
```

In another terminal:

```sh
tailscale serve --bg 4174
```

Open <https://wtb.tailf4ab12.ts.net/> on the iPad with Tailscale connected, without
adding a port. Prepared stories in this host's local library open directly; the
iPad does not need to download or import them first. Browser downloads are only
needed for reading offline on the iPad.

After rebooting, run `npm run serve:library` again and leave it running. Tailscale
Serve retains its background configuration. The Vite configuration permits the
exact hostname above for both development and preview. After fixing a connection
failure, reload the iPad tab to refresh host-library detection.

## More

- [Available stories, languages, and voices](docs/content-inventory.md)
- [Setup, downloads, and offline reading](docs/standalone-app.md)
- [Build and hosting](docs/deployment.md)
- [Technical reference and known limits](docs/project-reference.md)
