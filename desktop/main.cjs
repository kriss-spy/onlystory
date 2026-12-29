const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  session,
  dialog,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('node:http');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { SourceDownloader } = require('./source-downloader.cjs');
const { MediaConverter } = require('./media-converter.cjs');
const { extractBaCatalog } = require('./ba-database.cjs');
const { downloadBaRussian } = require('./ba-russian.cjs');

const profile = process.argv.find((arg) =>
  arg.startsWith('--onlystory-profile='),
);
if (profile)
  app.setPath(
    'userData',
    path.resolve(profile.slice('--onlystory-profile='.length)),
  );
app.setAppUserModelId('app.onlystory.reader');
let mainWindow;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      const root = path.join(__dirname, 'web');
      // Allow only the bundled startup script that restores theme and language
      // before the application loads. Browsers normalize HTML line endings.
      const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
      const startup = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
      const startupPolicy = startup
        ? " 'sha256-" +
          createHash('sha256')
            .update(startup.replace(/\r\n?/g, '\n'))
            .digest('base64') +
          "'"
        : '';
      // Static loopback hosting runs inside this executable, costs nothing, and
      // needs no external service. Keep its origin stable for the saved library.
      const portFile = path.join(app.getPath('userData'), 'runtime-port.json');
      const previous = fs.existsSync(portFile)
        ? JSON.parse(fs.readFileSync(portFile, 'utf8'))
        : {};
      const port = previous.port ?? 0;
      const mime = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.json': 'application/json',
        '.css': 'text/css',
        '.wasm': 'application/wasm',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.webmanifest': 'application/manifest+json',
        '.woff2': 'font/woff2',
      };
      const downloader = new SourceDownloader(
        path.join(app.getPath('userData'), 'originals'),
        JSON.parse(
          fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8'),
        ),
      );
      const baDbTempRoot = path.join(app.getPath('userData'), 'ba-db-tmp');
      void fs.promises
        .rm(baDbTempRoot, { recursive: true, force: true })
        .catch(() => {});
      const originalsToken = randomBytes(24).toString('hex');
      const originalsTokenBuf = Buffer.from(originalsToken, 'utf8');
      const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        if (!['GET', 'HEAD'].includes(request.method))
          return response.writeHead(405).end();
        if (url.pathname.startsWith('/__onlystory/originals/')) {
          const match =
            /^\/__onlystory\/originals\/([a-f0-9]{48})\/(\d+)$/.exec(
              url.pathname,
            );
          if (!match) return response.writeHead(404).end();
          const supplied = Buffer.from(match[1], 'utf8');
          if (
            supplied.length !== originalsTokenBuf.length ||
            !timingSafeEqual(supplied, originalsTokenBuf)
          )
            return response.writeHead(403).end();
          const entry = downloader.getVerifiedFile(Number(match[2]));
          if (!entry || !fs.existsSync(entry.file))
            return response.writeHead(404).end();
          const stat = fs.statSync(entry.file);
          if (!stat.isFile() || stat.size !== entry.bytes)
            return response.writeHead(404).end();
          response.setHeader('Content-Type', 'application/octet-stream');
          response.setHeader('Content-Length', entry.bytes);
          response.setHeader('Cache-Control', 'no-store');
          response.setHeader('X-Content-Type-Options', 'nosniff');
          if (request.method === 'HEAD') return response.end();
          fs.createReadStream(entry.file).pipe(response);
          return;
        }
        if (url.pathname.startsWith('/__onlystory/dynamic/')) {
          const match =
            /^\/__onlystory\/dynamic\/([a-f0-9]{48})\/([a-f0-9]{64})$/.exec(
              url.pathname,
            );
          if (!match) return response.writeHead(404).end();
          const supplied = Buffer.from(match[1], 'utf8');
          if (
            supplied.length !== originalsTokenBuf.length ||
            !timingSafeEqual(supplied, originalsTokenBuf)
          )
            return response.writeHead(403).end();
          const entry = downloader.getVerifiedDynamicFile(match[2]);
          if (!entry || !fs.existsSync(entry.file))
            return response.writeHead(404).end();
          const stat = fs.statSync(entry.file);
          if (!stat.isFile() || stat.size !== entry.bytes)
            return response.writeHead(404).end();
          response.setHeader('Content-Type', 'application/octet-stream');
          response.setHeader('Content-Length', entry.bytes);
          response.setHeader('Cache-Control', 'no-store');
          response.setHeader('X-Content-Type-Options', 'nosniff');
          if (request.method === 'HEAD') return response.end();
          fs.createReadStream(entry.file).pipe(response);
          return;
        }
        if (url.pathname.startsWith('/private/'))
          return response.writeHead(404).end();
        let relative;
        try {
          relative = decodeURIComponent(url.pathname);
        } catch {
          return response.writeHead(400).end();
        }
        // The startup URL is the web root. Resolve it to a file before the
        // containment check, which only accepts children of the web directory.
        if (relative === '/') relative = '/index.html';
        let file = path.resolve(root, '.' + relative);
        if (!file.startsWith(root + path.sep))
          return response.writeHead(403).end();
        if (!path.extname(relative)) file = path.join(root, 'index.html');
        if (!fs.existsSync(file) || !fs.statSync(file).isFile())
          return response.writeHead(404).end();
        response.setHeader(
          'Content-Type',
          mime[path.extname(file)] || 'application/octet-stream',
        );
        response.setHeader('Content-Length', fs.statSync(file).size);
        response.setHeader('X-Content-Type-Options', 'nosniff');
        const codecWorker = /^worker-.*\.js$/.test(path.basename(file));
        response.setHeader(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'${file === path.join(root, 'index.html') ? startupPolicy : ''}${codecWorker ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://storage.sekai.best; media-src 'self' blob:; connect-src 'self' https: blob:; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-src 'none'`,
        );
        if (request.method === 'HEAD') return response.end();
        fs.createReadStream(file).pipe(response);
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      const developmentUrl = process.env.ONLYSTORY_DEV_URL;
      if (developmentUrl) {
        const url = new URL(developmentUrl);
        if (
          app.isPackaged ||
          url.protocol !== 'http:' ||
          !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
          url.username ||
          url.password
        )
          throw Error('Development URL must use a local HTTP server.');
      }
      const ORIGIN = developmentUrl
        ? new URL(developmentUrl).origin
        : `http://127.0.0.1:${server.address().port}`;
      const shellHash = createHash('sha256').update(html).digest('hex');
      // A previous cache-first worker can serve the old index before the
      // new renderer starts. Remove only its registration on a build change.
      // Keep the port, Cache Storage, IndexedDB and localStorage intact.
      if (!developmentUrl && port && previous.shell !== shellHash) {
        await session.defaultSession.clearStorageData({
          origin: ORIGIN,
          storages: ['serviceworkers'],
        });
      }
      fs.writeFileSync(
        portFile,
        JSON.stringify({
          port: server.address().port,
          shell: developmentUrl ? previous.shell : shellHash,
        }),
      );
      app.on('before-quit', () => {
        server.closeAllConnections();
        server.close();
      });
      const converter = new MediaConverter(
        path.join(app.getPath('userData'), 'converted'),
        JSON.parse(
          fs.readFileSync(
            path.join(__dirname, 'native-transforms.json'),
            'utf8',
          ),
        ),
        path.join(
          __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'),
          'tools',
          process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
        ),
      );
      const trusted = (event) => {
        if (
          !mainWindow ||
          event.sender !== mainWindow.webContents ||
          event.senderFrame !== event.sender.mainFrame ||
          !event.senderFrame.url.startsWith(ORIGIN + '/')
        )
          throw Error('Untrusted download request.');
      };
      const { updateKind, downloadUpdate, prepareInstall } =
        await import('./app-update.mjs');
      const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
      const kind =
        app.isPackaged &&
        updateKind(process.platform, process.arch, portableDir);
      let pendingUpdate;
      let readyUpdate;
      let installing = false;
      function discardUpdate() {
        if (installing) return;
        pendingUpdate?.abort();
        if (readyUpdate) {
          void fs.promises
            .rm(readyUpdate.directory, { recursive: true, force: true })
            .catch(() => {});
          readyUpdate = undefined;
        }
      }
      app.on('before-quit', discardUpdate);
      ipcMain.handle('onlystory:update-cancel', (event) => {
        trusted(event);
        discardUpdate();
      });
      ipcMain.handle(
        'onlystory:update-download',
        async (event, tag, channel) => {
          trusted(event);
          if (!kind || pendingUpdate || installing)
            throw Error('Update unavailable.');
          discardUpdate();
          const controller = new AbortController();
          pendingUpdate = controller;
          try {
            readyUpdate = await downloadUpdate({
              tag,
              channel,
              kind,
              current: app.getVersion(),
              temp: app.getPath('temp'),
              signal: controller.signal,
              onProgress: (percent) => {
                if (!event.sender.isDestroyed())
                  event.sender.send('onlystory:update-progress', percent);
              },
            });
            if (controller.signal.aborted) {
              discardUpdate();
              controller.signal.throwIfAborted();
            }
          } finally {
            pendingUpdate = undefined;
          }
        },
      );
      ipcMain.handle('onlystory:update-install', async (event) => {
        trusted(event);
        if (!readyUpdate || installing) throw Error('No update is ready.');
        const update = readyUpdate;
        installing = true;
        try {
          const installer = kind === 'setup';
          const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'question',
            message: `Update to Onlystory ${update.version}?`,
            detail: installer
              ? 'Onlystory will close and open the unsigned Windows installer from GitHub.'
              : kind === 'linux'
                ? 'Onlystory will restart from a new folder. If ~/.local/bin/onlystory links to this copy, it will switch to the new one. Update other shortcuts manually.'
                : 'Onlystory will restart using the new copy beside your current app. Keep using that copy for future launches.',
            buttons: [
              installer ? 'Open installer' : 'Restart and update',
              'Cancel',
            ],
            defaultId: 1,
            cancelId: 1,
          });
          if (response !== 0) return false;
          const target = await prepareInstall(update, {
            exe: process.execPath,
            portableDir,
          });
          if (installer) {
            const failure = await shell.openPath(target);
            if (failure) throw Error(failure);
          } else {
            app.relaunch({ execPath: target, args: profile ? [profile] : [] });
            await fs.promises
              .rm(update.directory, { recursive: true, force: true })
              .catch(() => {});
          }
          readyUpdate = undefined;
          app.quit();
          return true;
        } finally {
          installing = false;
        }
      });
      ipcMain.handle('onlystory:original', (event, id) => {
        trusted(event);
        return downloader.read(id);
      });
      ipcMain.handle('onlystory:prepare-original', async (event, id) => {
        trusted(event);
        const ensured = await downloader.ensure(id);
        if (!developmentUrl) {
          return {
            kind: 'url',
            url: `${ORIGIN}/__onlystory/originals/${originalsToken}/${id}`,
            bytes: ensured.bytes,
            sha256: ensured.sha256,
            verified: true,
          };
        }
        const body = await fs.promises.readFile(ensured.file);
        return {
          kind: 'bytes',
          bytes: new Uint8Array(body),
          sha256: ensured.sha256,
          verified: true,
        };
      });
      ipcMain.handle('onlystory:fetch-allowlisted', (event, url, options) => {
        trusted(event);
        return downloader.fetchAllowlisted(url, options);
      });
      ipcMain.handle('onlystory:prepare-catalog-asset', async (event, spec) => {
        trusted(event);
        const ensured = await downloader.ensureCatalogAsset(spec);
        if (!developmentUrl) {
          return {
            kind: 'url',
            url: `${ORIGIN}/__onlystory/dynamic/${originalsToken}/${ensured.key}`,
            bytes: ensured.bytes,
            sha256: ensured.sha256,
            crc: ensured.crc,
            verified: true,
          };
        }
        const body = await fs.promises.readFile(ensured.file);
        return {
          kind: 'bytes',
          bytes: new Uint8Array(body),
          sha256: ensured.sha256,
          crc: ensured.crc,
          verified: true,
        };
      });
      ipcMain.handle('onlystory:read-catalog-asset', (event, spec) => {
        trusted(event);
        return downloader.readCatalogAsset(spec);
      });
      ipcMain.handle('onlystory:download-ba-russian', (event, version) => {
        trusted(event);
        return downloadBaRussian(downloader.controller.signal, version);
      });
      ipcMain.handle('onlystory:extract-ba-catalog', (event, request) => {
        trusted(event);
        return extractBaCatalog(downloader, request, baDbTempRoot);
      });
      ipcMain.handle('onlystory:cancel', (event) => {
        trusted(event);
        downloader.cancel();
        converter.cancel();
      });
      ipcMain.handle('onlystory:convert', (event, id, inputs) => {
        trusted(event);
        return converter.read(id, inputs);
      });
      ipcMain.handle('onlystory:convert-ba-visual', (event, bytes) => {
        trusted(event);
        return converter.convertBaVisual(bytes, downloader.dynamicVerified);
      });
      ipcMain.handle('onlystory:convert-audio', (event, format, bytes) => {
        trusted(event);
        return converter.convertAudio(format, bytes);
      });
      const permissions = session.defaultSession;
      permissions.setPermissionRequestHandler(
        (_contents, permission, callback) =>
          callback(permission === 'fullscreen'),
      );
      permissions.setPermissionCheckHandler(
        (_contents, permission) => permission === 'fullscreen',
      );
      mainWindow = new BrowserWindow({
        width: 1280,
        height: 850,
        minWidth: 700,
        minHeight: 500,
        title: 'Onlystory',
        icon: path.join(__dirname, 'icon.ico'),
        backgroundColor: '#151d20',
        autoHideMenuBar: true,
        webPreferences: {
          additionalArguments: kind ? ['--onlystory-update-kind=' + kind] : [],
          preload: path.join(__dirname, 'preload.cjs'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      mainWindow.setMenu(null);
      mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//.test(url)) void shell.openExternal(url);
        return { action: 'deny' };
      });
      mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith(ORIGIN + '/')) event.preventDefault();
      });
      mainWindow.on('closed', () => {
        downloader.cancel();
        converter.cancel();
        mainWindow = null;
      });
      await mainWindow.loadURL(developmentUrl || ORIGIN + '/');
    })
    .catch((error) => {
      console.error(error);
      dialog.showErrorBox('Onlystory could not start', error.message);
      app.exit(1);
    });
  app.on('window-all-closed', () => app.quit());
}
