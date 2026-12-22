# Onlystory

Read stories from **Blue Archive, Project SEKAI, and Girls' Frontline 1 & 2** in one app, with original visuals, audio, choices, bookmarks, and offline reading.

## Download

[**Get the latest release**](https://github.com/kriss-spy/onlystory/releases/latest)

| Platform    | Download                                                                                                          | Open                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Windows x64 | [Portable .exe](https://github.com/kriss-spy/onlystory/releases/latest/download/Onlystory-0.3.1-portable-x64.exe) | Run it. No installation needed.          |
| Windows x64 | [Installer .exe](https://github.com/kriss-spy/onlystory/releases/latest/download/Onlystory-0.3.1-Setup-x64.exe)   | Install, then open Onlystory.            |
| Linux x64   | [tar.gz](https://github.com/kriss-spy/onlystory/releases/latest/download/Onlystory-0.3.1-linux-x64.tar.gz)        | Extract, then run `./onlystory-desktop`. |

Windows apps are unsigned. Linux needs a graphical desktop and Electron's system libraries. See the release notes for verification details and checksums.

To check for desktop updates, open **Settings → Library → App installation**. Choose **Stable** (default) or **Stable + prereleases**, then **Check for updates**. If you’re on preview 5 or earlier, [install preview 6 manually](https://github.com/kriss-spy/onlystory/releases/tag/v0.4.0-pre.6) to get the channel picker.

## Get started

[Watch the Blue Archive demo on YouTube](https://youtu.be/5lmKZqsqZWI).

1. Open a game and find a story.
2. Download it, then choose **Read story**.
3. Downloaded stories stay available offline. Progress saves automatically.

**Blue Archive, Project SEKAI, and Girls' Frontline 1** download from the desktop app. **Girls' Frontline 2** currently needs a separately prepared local library; its stories are not bundled.

Event badges **JP / CN / EN** show supported dialogue languages. Availability varies by story.

For Blue Archive, follow the [getting-started guide](docs/blue-archive-get-started.md) to download a whole collection, choose a dialogue language and set up the reader.

To run Onlystory in a browser, follow the [web app setup instructions](docs/standalone-app.md#using-the-web-app). Blue Archive stories require downloading the original files and selecting them in the app to import.

## Screenshots

Shown in dark mode.

Game library and reading progress.

![Game library and reading progress](docs/screenshots/game-library.png)

Blue Archive collections with school filters, search and card layouts.

![Blue Archive collections with a left sidebar, school filters and searchable cards](docs/screenshots/blue-archive-catalog.png)

Story lists keep collection artwork, dialogue languages and reading progress beside searchable chapters.

![Blue Archive collection sidebar beside its searchable story list](docs/screenshots/blue-archive-stories.png)

Blue Archive reader with chapter navigation and English dialogue.

![Blue Archive reader with chapter navigation and English dialogue](docs/screenshots/blue-archive-reader.jpg)

## Main features

- Shared catalog and story-list sidebars, with search, filters and list, table or card layouts.
- Original story scenes with character animation, backgrounds, music, voices and choices where supported.
- A story progress bar with choice markers. Seek along your selected route; unanswered choices pause further navigation.
- A dialogue language switch in the reader. App menus and catalog titles have separate language settings.
- Automatic progress saving, passage bookmarks, searchable history and named save points.
- Auto reading, fast-forward, keyboard shortcuts and a chapter panel for moving between stories.
- Light, dark and game themes, adjustable dialogue opacity, text size, reading speed and audio levels.
- Whole-collection downloads, download history and offline reading after installation.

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
