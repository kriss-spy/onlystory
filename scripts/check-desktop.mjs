// No game library or external downloads required. Stub the upstream HTTP
// responses in Electron's main process, keeping the real preload and downloader.
import { expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { verifyRestart } from './desktop-checks/launch.mjs';

const id = 'gfl1-qa';
const chapter = '/private/gfl1/chapters/qa.json';
const version = JSON.parse(
  readFileSync('scripts/ba-jp-schema-1.73.json', 'utf8'),
).gameVersion;
const story = {
  id,
  game: 'gfl1',
  story: 'QA event',
  collectionId: 'gfl1-qa-event',
  title: 'Briefing',
  category: 'Event',
  date: '2026-01-01',
  order: 1,
  minutes: 1,
  availability: 'available',
  origin: 'game',
  textLocales: ['en'],
  capabilities: [],
  nodes: [],
  entryNodeId: 'qa:1',
  assets: [
    chapter,
    '/private/gfl1/source/qa.txt',
    '/private/gfl1/images/old.webp',
  ],
  content: { url: chapter, count: 2, format: 'gfl1-story-v1' },
};
await verifyRestart({
  executablePath: process.env.ONLYSTORY_EXE,
  async setup(app) {
    // Stub PJSK at its renderer fetch boundary, before service-worker control
    // or cross-origin request interception can affect the simulated response.
    await app.context().route('https://**', (route) => route.abort());
    await app.context().addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith('https://raw.githubusercontent.com/Sekai-World/')) {
          init?.signal?.throwIfAborted();
          return Response.json([]);
        }
        return fetch(input, init);
      };
    });
    await app.evaluate(({ shell, session }) => {
      // An unrelated shell asset must never hold up desktop media playback.
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://127.0.0.1/icons/app-maskable-512.png'] },
        (_request, done) => done({ cancel: true }),
      );
      shell.openExternal = async (url) => {
        globalThis.openedExternal = url;
      };
      globalThis.fetch = async (url) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === 'yostar-serverinfo.bluearchiveyostar.com')
          return new Response(null, { status: 403 });
        if (
          hostname === 'gfus-cdn.sunborngame.com' &&
          pathname === '/android/qa.ab'
        )
          return new Response('media');
        if (hostname === 'raw.githubusercontent.com') {
          if (pathname.endsWith('/qa.txt') && !globalThis.scriptReady)
            return new Response(null, { status: 503 });
          if (pathname.endsWith('/avgtxt/qa.txt'))
            return new Response(
              '()||<BIN>0</BIN><Speaker>Kalina</Speaker>:Offline briefing.\n',
            );
          if (pathname.endsWith('/avgtxt/profiles.txt'))
            return new Response('black\n');
          if (pathname.endsWith('/resdata_no_hash.json'))
            return Response.json({});
          if (pathname.endsWith('.json')) return Response.json([]);
          if (pathname.endsWith('.txt')) return new Response('');
        }
        return new Response(null, { status: 404 });
      };
    });
  },
  async online(page, app) {
    const origin = new URL(page.url()).origin;
    const external = 'https://example.invalid/onlystory';
    await page.evaluate((url) => void window.open(url, '_blank'), external);
    await expect
      .poll(() => app.evaluate(() => globalThis.openedExternal))
      .toBe(external);
    // Leave the app before seeding the temporary QA profile. Otherwise a
    // deferred first-launch sync can overwrite the supplied catalog mid-test.
    await page.goto(origin + '/manifest.webmanifest');
    await page.evaluate(
      async ({ story, version }) => {
        await new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase('onlystory.user-catalog.v1');
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
          request.onblocked = () => reject(Error('QA catalog is still in use'));
        });
        localStorage.setItem(
          'onlystory.v1',
          JSON.stringify({
            version: 1,
            preferences: { autoSyncOnStartup: true },
          }),
        );
        localStorage.setItem(
          'onlystory.user-catalog.v1',
          JSON.stringify({
            version: 1,
            episodes: [story],
            syncState: {
              ba: {
                region: 'jp',
                version: 'JP snapshot ' + version,
                lastSyncedAt: '2026-01-01T00:00:00Z',
              },
            },
          }),
        );
      },
      { story, version },
    );
    await page.goto(origin + '/downloads/storage');
    // The mock server has no database. An unchanged startup check must
    // reuse the saved snapshot without requesting a full manual rescan.
    await expect(page.locator('.sync-status-summary')).toContainText(
      'JP snapshot ' + version,
      { timeout: 15000 },
    );
    await expect(page.locator('.sync-status-button')).toHaveAttribute(
      'data-sync-status',
      'snapshot',
    );
    const spec = {
      url: 'https://gfus-cdn.sunborngame.com/android/qa.ab',
      bytes: 5,
      sha1: createHash('sha1').update('media').digest('hex'),
    };
    const read = (spec) =>
      page.evaluate(
        async (spec) =>
          new TextDecoder().decode(
            await window.onlystoryDesktop.readCatalogAsset(spec),
          ),
        spec,
      );
    expect(await read(spec)).toBe('media');
    await expect(read({ ...spec, sha1: '0'.repeat(40) })).rejects.toThrow(
      /checksum mismatch/i,
    );
    await page.goto(origin + '/games/gfl1');
    const row = page.locator('.event-row').filter({ hasText: story.story });
    const download = row.locator('.direct-download');
    await download.click();
    await expect(download).toContainText('Retry');
    await app.evaluate(() => {
      globalThis.scriptReady = true;
    });
    await download.click();
    await expect(row.locator('.downloaded-mark')).toBeVisible({
      timeout: 15000,
    });
    expect(
      await page.evaluate(
        (id) =>
          JSON.parse(localStorage.getItem('onlystory.v1')).installations[id]
            .files,
        id,
      ),
    ).toEqual([chapter]);
    // Simulate a cached shell installed by an older release. A stale worker
    // would serve this marker on the first navigation after upgrading.
    await page.evaluate(async () => {
      if (
        (await caches.keys()).some((name) =>
          name.startsWith('onlystory.shell.'),
        )
      )
        throw Error('Desktop duplicated the bundled app in Cache Storage');
      const cache = await caches.open('onlystory.shell.previous');
      const html = await (await fetch('/index.html')).text();
      await cache.put(
        '/index.html',
        new Response(html.replace('<head>', '<head><meta name="old-shell">'), {
          headers: { 'Content-Type': 'text/html' },
        }),
      );
      if (
        !(await (await cache.match('/index.html')).text()).includes('old-shell')
      )
        throw Error('Could not mark the old shell');
    });
  },
  beforeRestart(profile) {
    // Previous desktop builds recorded only the port.
    const file = path.join(profile, 'runtime-port.json');
    const { port } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ port }));
  },
  async offline(page) {
    await expect(page.locator('meta[name="old-shell"]')).toHaveCount(0);
    await page.goto(new URL(page.url()).origin + '/read/gfl1/' + id);
    await expect(page.locator('.dialogue-window')).toContainText(
      'Offline briefing.',
    );
    return { chapter: id, snapshot: version };
  },
});
