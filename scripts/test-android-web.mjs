// Run the same test scripts against the APK's packaged frontend when the host
// cannot run Android WebView. No server, external network or Android profile.
import { openAsBlob, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { chromium } from '@playwright/test';

function mockBridge() {
  const files = new Map();
  const partial = new Map();
  const fetch = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(input.url ?? input, location.href).href;
    const file = files.get(url);
    if (!file) return fetch(input, init);
    const range = new Headers(init?.headers ?? input.headers).get('Range');
    if (!range)
      return Promise.resolve(
        new Response(file.body, {
          headers: { 'Content-Type': file.contentType },
        }),
      );
    const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range);
    const size = file.body.length;
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    return Promise.resolve(
      new Response(file.body.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Content-Length': String(end - start + 1),
        },
      }),
    );
  };

  const methods = {
    storage: () => ({ bytes: 0 }),
    listMedia: () => ({ keys: [...files.keys()], sizes: {} }),
    getMedia: ({ key }) => files.get(key) ?? {},
    putMedia({ key, append, complete, base64, contentType }) {
      if (append && !partial.has(key))
        throw Error('Missing first media chunk.');
      const data = (append ? partial.get(key) : '') + atob(base64);
      if (!complete) {
        partial.set(key, data);
        return {};
      }
      files.set(key, {
        contentType,
        bytes: data.length,
        url: key,
        body: Uint8Array.from(data, (c) => c.charCodeAt(0)),
      });
      partial.delete(key);
      return {};
    },
    removeMedia({ key }) {
      files.delete(key);
      partial.delete(key);
      return {};
    },
    cancelDownloads: () => ({}),
    fetchAllowlisted({ url }) {
      throw Error(
        'Network error (' +
          new URL(url).hostname +
          '): Offline test. Network disabled.',
      );
    },
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      {
        name: 'Onlystory',
        methods: Object.keys(methods).map((name) => ({
          name,
          rtype: 'promise',
        })),
      },
    ],
    nativePromise: async (_, name, options) => methods[name](options),
  };
}

const apk = process.argv[2];
const zip = new ZipReader(new BlobReader(await openAsBlob(apk)), {
  useWebWorkers: false,
});
const browser = await chromium.launch();
try {
  const assets = new Map(
    (await zip.getEntries()).map((entry) => [entry.filename, entry]),
  );
  const types = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html',
    '.json': 'application/json',
    '.wasm': 'application/wasm',
  };
  const page = await browser.newPage({
    viewport: { width: 400, height: 780 },
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://localhost') return route.abort();
    const path =
      url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = assets.get('assets/public' + path);
    if (!file) return route.fulfill({ status: 404 });
    return route.fulfill({
      body: Buffer.from(await file.getData(new Uint8ArrayWriter())),
      contentType: types[extname(path)] ?? 'application/octet-stream',
    });
  });
  await page.addInitScript(mockBridge);
  await page.goto('https://localhost/');
  await page.waitForSelector('.app-header');
  const scripts = ['offline-smoke.js', 'gfl1-storage.js'].map((name) =>
    readFileSync(
      new URL('../android/app/src/androidTest/assets/' + name, import.meta.url),
      'utf8',
    ),
  );
  await page.evaluate(
    scripts.join('\n') +
      '\nvoid runStoryTest("pjsk-cn-unit-4","offline-smoke")',
  );
  await page.waitForFunction(
    () => window.storyTest.failure || window.storyTest.passage,
    null,
    { timeout: 120000 },
  );
  const result = await page.evaluate(() => window.storyTest);
  if (result.passage !== 'offline-smoke')
    throw Error(result.failure ?? result.step);
  if (errors.length) throw errors[0];
  console.log(
    'PASS packaged reader in Chromium with a simulated Android bridge (GFL1, Project SEKAI, GFL2 notice).',
  );
} finally {
  await browser.close();
  await zip.close();
}
