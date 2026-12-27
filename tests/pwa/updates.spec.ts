import { expect, test as base, type Page } from '@playwright/test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { libraryMiddleware } from '../../scripts/library-server.mjs';
import { pwaPlugin } from '../../scripts/pwa-plugin.mjs';

// Exercise the real build plugin with a small, mutable deployment.
function publish(root: string, version: string, script = '') {
  rmSync(join(root, 'assets'), { recursive: true, force: true });
  for (const dir of ['assets', 'vendor/example', 'catalog-art'])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(
    join(root, 'index.html'),
    `${script}<body>\n${version}\n</body>`,
  );
  writeFileSync(join(root, 'vendor/example/LICENSE'), 'original notice');
  writeFileSync(join(root, `assets/lazy-${version}.js`), version);
  writeFileSync(join(root, 'vendor/runtime.js'), version);
  writeFileSync(join(root, 'vendor/stable.js'), 'stable');
  writeFileSync(join(root, 'catalog-art/cover.webp'), 'cover');
  if (version.startsWith('large'))
    writeFileSync(join(root, 'assets/large.bin'), Buffer.alloc(2 ** 20));
  if (version === 'large-extra')
    writeFileSync(join(root, 'assets/extra.bin'), Buffer.alloc(2 ** 20));
  const plugin = pwaPlugin();
  plugin.configResolved({ root, build: { outDir: '.' } });
  plugin.closeBundle.handler();
}

async function update(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const result = new Promise<string>((resolve) => {
      registration.addEventListener(
        'updatefound',
        () => {
          const worker = registration.installing!;
          worker.addEventListener('statechange', () => {
            if (worker.state !== 'installing') resolve(worker.state);
          });
        },
        { once: true },
      );
    });
    await registration.update();
    return result;
  });
}

async function activate(page: Page) {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const changed = new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => resolve(),
        { once: true },
      ),
    );
    registration.waiting!.postMessage({ type: 'ACTIVATE_UPDATE' });
    await changed;
  });
}

const test = base.extend<{
  injectScript: boolean;
  host: { root: string; requests: string[]; rewriteHtml: boolean };
}>({
  injectScript: [false, { option: true }],
  host: async ({ page, injectScript }, use) => {
    const root = mkdtempSync(join(tmpdir(), 'onlystory-update-'));
    const serve = libraryMiddleware(root, root);
    const host = { root, requests: [] as string[], rewriteHtml: false };
    const server = createServer((req, res) => {
      host.requests.push(req.url!);
      if (injectScript && req.url === '/index.html') {
        const html = readFileSync(join(root, 'index.html'), 'utf8');
        const body = gzipSync(
          html
            .replace('<body>', '<script src="/metrics.js"></script><body>')
            .replace(
              '</body>',
              '<!-- beacon --><script>window.injected = true</script><!-- end --></body>',
            ),
        );
        res
          .writeHead(200, {
            'Content-Type': 'text/html',
            'Content-Security-Policy': "object-src 'none'",
            'Content-Encoding': 'gzip',
            'Content-Length': body.length,
          })
          .end(body);
        return;
      }
      if (
        host.rewriteHtml &&
        req.url === '/index.html' &&
        !req.headers['cache-control']?.includes('no-transform')
      ) {
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end('<body>transformed</body>');
        return;
      }
      serve(req, res);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    try {
      publish(root, 'first');
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
      });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);

      await use(host);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      rmSync(root, { recursive: true, force: true });
    }
  },
});

test.describe('a host that injects an analytics script despite no-transform', () => {
  test.use({ injectScript: true });

  test('first install and upgrade cache only the original page with host policy intact', async ({
    page,
    context,
    host: { root },
  }) => {
    for (const version of ['first', 'second']) {
      if (version === 'second') {
        publish(root, version, '<script>window.app = true</script>');
        const original = readFileSync(join(root, 'index.html'), 'utf8');
        writeFileSync(
          join(root, 'index.html'),
          original.replace('true', 'false'),
        );
        expect(await update(page)).toBe('redundant');
        writeFileSync(join(root, 'index.html'), original);
        expect(await update(page)).toBe('installed');
        await activate(page);
      }
      await context.setOffline(true);
      const response = (await page.reload())!;
      expect(await response.text()).toBe(
        readFileSync(join(root, 'index.html'), 'utf8'),
      );
      expect(response.headers()['content-security-policy']).toBe(
        "object-src 'none'",
      );
      expect(response.headers()['content-encoding']).toBeUndefined();
      await expect(page.locator('body')).toHaveText(version);
      await context.setOffline(false);
    }
  });
});

test('compact manifests still have to match the published values', async ({
  page,
  host: { root },
}) => {
  const file = join(root, 'manifest.webmanifest');
  writeFileSync(file, '{ "name": "Onlystory" }\n');
  publish(root, 'second');
  writeFileSync(file, '{"name":"Other"}');
  expect(await update(page)).toBe('redundant');
  writeFileSync(file, '{"name":"Onlystory"}');
  expect(await update(page)).toBe('installed');
});

test('only changed or damaged assets transfer and only activated builds serve chunks', async ({
  page,
  context,
  host: { root, requests },
}) => {
  publish(root, 'broken');
  // A stale file served with HTTP 200 must still fail integrity validation.
  writeFileSync(join(root, 'vendor/runtime.js'), 'first');
  expect(await update(page)).toBe('redundant');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('body')).toHaveText('first');
  await context.setOffline(false);

  publish(root, 'waiting');
  requests.length = 0;
  expect(await update(page)).toBe('installed');
  expect(requests.sort()).toEqual([
    '/assets/lazy-waiting.js',
    '/index.html',
    '/sw.js',
    '/vendor/runtime.js',
  ]);
  await context.setOffline(true);
  expect(
    await page.evaluate(async () => ({
      runtime: await (await fetch('/vendor/runtime.js')).text(),
      waiting: await fetch('/assets/lazy-waiting.js').then(
        () => true,
        () => false,
      ),
    })),
  ).toEqual({ runtime: 'first', waiting: false });
  await context.setOffline(false);

  // Supersede a waiting update, keeping the build actually used by this tab.
  publish(root, 'latest');
  await page.evaluate(async () => {
    const [name] = (await caches.keys()).filter((key) =>
      key.startsWith('onlystory.shell.'),
    );
    const cache = await caches.open(name);
    await cache.put('/vendor/stable.js', new Response('damaged'));
  });
  requests.length = 0;
  expect(await update(page)).toBe('installed');
  expect(requests).toContain('/vendor/stable.js');
  expect(requests).not.toContain('/catalog-art/cover.webp');
  await context.setOffline(true);
  await activate(page);
  expect(
    await page.evaluate(async () =>
      Promise.all(
        [
          '/assets/lazy-first.js',
          '/assets/lazy-latest.js',
          '/vendor/runtime.js',
          '/vendor/stable.js',
          '/catalog-art/cover.webp',
        ].map(async (url) => (await fetch(url)).text()),
      ),
    ),
  ).toEqual(['first', 'latest', 'latest', 'stable', 'cover']);
  await page.reload();
  await expect(page.locator('body')).toHaveText('latest');
});

test('quota exhaustion rejects the candidate and leaves a retryable offline app', async ({
  page,
  context,
  host: { root },
}) => {
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  const shells = () => page.evaluate(() => caches.keys());
  const initial = await shells();
  publish(root, 'large');
  const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
  await cdp.send('Storage.overrideQuotaForOrigin', {
    origin,
    quotaSize: usage + 128 * 1024,
  });
  expect(await update(page)).toBe('redundant');
  expect(await shells()).toEqual(initial);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('body')).toHaveText('first');
  await context.setOffline(false);
  await cdp.send('Storage.overrideQuotaForOrigin', { origin });
  expect(await update(page)).toBe('installed');
  await context.setOffline(true);
  await activate(page);
  await page.reload();
  await expect(page.locator('body')).toHaveText('large');
});

test('a partial copy releases quota before an immediate retry', async ({
  page,
  context,
  host: { root },
}) => {
  publish(root, 'large');
  expect(await update(page)).toBe('installed');
  await activate(page);
  await page.waitForFunction(
    () => navigator.serviceWorker.controller?.state === 'activated',
  );
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
  const headroom = (mib: number) =>
    cdp.send('Storage.overrideQuotaForOrigin', {
      origin,
      quotaSize: usage + mib * 2 ** 20,
    });
  // Copy 1 MiB locally, then run out of space fetching another 1 MiB.
  publish(root, 'large-extra');
  await headroom(1.5);
  expect(await update(page)).toBe('redundant');
  await headroom(2.5);
  expect(await update(page)).toBe('installed');
  await context.setOffline(true);
  await activate(page);
  await page.reload();
  await expect(page.locator('body')).toHaveText('large-extra');
});

test('repeated updates fit a two-shell quota and keep the previous lazy chunk', async ({
  page,
  context,
  host: { root },
}) => {
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  const { usage } = await cdp.send('Storage.getUsageAndQuota', { origin });
  // Each build includes a 1 MiB file. A third full copy would exceed quota.
  await cdp.send('Storage.overrideQuotaForOrigin', {
    origin,
    quotaSize: usage + 2.5 * 2 ** 20,
  });
  // The first activation supersedes this waiting shell. Its bytes must be
  // reclaimed before the next update can fit.
  publish(root, 'large-waiting');
  expect(await update(page)).toBe('installed');
  // Hold a handle so garbage collection cannot hide a quota leak.
  const waiting = await page.evaluateHandle(async () =>
    caches.open((await caches.keys()).at(-1)!),
  );
  for (const version of ['large-one', 'large-two', 'large-three']) {
    publish(root, version);
    expect(await update(page)).toBe('installed');
    await activate(page);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller?.state === 'activated',
    );
  }
  await waiting.dispose();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('body')).toHaveText('large-three');
  expect(
    await page.evaluate(async () =>
      (await fetch('/assets/lazy-large-two.js')).text(),
    ),
  ).toBe('large-two');
});

test('a failed rollback preserves old chunks and retry tolerates host line endings', async ({
  page,
  context,
  host,
}) => {
  const { root, requests } = host;
  host.rewriteHtml = true;
  publish(root, 'second');
  expect(await update(page)).toBe('installed');
  await activate(page);
  await page.reload();
  await expect(page.locator('body')).toHaveText('second');
  publish(root, 'first');
  writeFileSync(join(root, 'index.html'), '<body>stale</body>');
  expect(await update(page)).toBe('redundant');
  // Fail again after copying assets into the old cache. Cleanup must keep
  // the lazy chunk that predates this attempt.
  writeFileSync(join(root, 'index.html'), '<body>\nfirst\n</body>');
  writeFileSync(join(root, 'vendor/runtime.js'), 'stale');
  expect(await update(page)).toBe('redundant');
  writeFileSync(join(root, 'vendor/runtime.js'), 'first');
  await context.setOffline(true);
  expect(
    await page.evaluate(async () =>
      (await fetch('/assets/lazy-first.js')).text(),
    ),
  ).toBe('first');
  await context.setOffline(false);

  // Simulate a static host normalizing line endings and rewriting extensionless paths.
  writeFileSync(join(root, 'index.html'), '<body>\r\nfirst\r\n</body>');
  writeFileSync(join(root, 'vendor/example/LICENSE'), '<body>fallback</body>');
  await page.evaluate(async () => {
    for (const key of await caches.keys()) {
      await (await caches.open(key)).delete('/catalog-art/cover.webp');
    }
  });
  requests.length = 0;
  expect(await update(page)).toBe('installed');
  expect(requests).toContain('/catalog-art/cover.webp');
  expect(requests).not.toContain('/vendor/example/LICENSE');
  await context.setOffline(true);
  await activate(page);
  await page.reload();
  await expect(page.locator('body')).toHaveText('first');
  expect(
    await page.evaluate(async () =>
      Promise.all(
        [
          '/assets/lazy-second.js',
          '/vendor/example/LICENSE',
          '/catalog-art/cover.webp',
        ].map(async (url) => (await fetch(url)).text()),
      ),
    ),
  ).toEqual(['second', 'original notice', 'cover']);
});

test('a mixed-profile timeout keeps live chunks for one activation without serving abandoned pages', async ({
  page,
  context,
  host: { root },
}) => {
  // A silent worker is indistinguishable from a legacy worker during migration.
  await context.serviceWorkers()[0].evaluate(() => {
    MessagePort.prototype.postMessage = () => {};
  });
  const stale = await page.evaluate(async () => {
    const legacy = await caches.open('onlystory.shell.legacy');
    await legacy.put('/index.html', new Response('<body>legacy</body>'));
    await legacy.put('/vendor/runtime.js', new Response('legacy runtime'));
    await legacy.put(
      '/assets/legacy.js',
      new Response('legacy', {
        headers: { 'Content-Type': 'text/javascript' },
      }),
    );
    const abandoned = await caches.open('onlystory.shell.verified.abandoned');
    await abandoned.put(
      '/assets/abandoned.js',
      new Response('incomplete', {
        headers: { 'Content-Type': 'text/javascript' },
      }),
    );
    await legacy.put(
      '/assets/fallback.js',
      new Response('<body>fallback</body>', {
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    await legacy.put('/assets/abandoned.html', new Response('abandoned'));
    return caches.keys();
  });

  publish(root, 'second');
  expect(await update(page)).toBe('installed');
  await context.setOffline(true);
  await activate(page);
  await page.reload();
  await expect(page.locator('body')).toHaveText('second');
  expect(
    await page.evaluate(async () =>
      Promise.all(
        [
          '/assets/lazy-first.js',
          '/assets/legacy.js',
          '/assets/abandoned.js',
          '/assets/fallback.js',
          '/assets/abandoned.html',
        ].map((url) =>
          fetch(url).then(
            (response) => response.text(),
            () => null,
          ),
        ),
      ),
    ),
  ).toEqual(['first', 'legacy', null, null, null]);

  // The possible predecessors remain usable without duplicating runtimes.
  await expect
    .poll(() =>
      page.evaluate(
        async (names) =>
          Promise.all(
            names.map(
              async (cacheName) =>
                !!(await caches.match('/vendor/runtime.js', { cacheName })),
            ),
          ),
        stale,
      ),
    )
    .toEqual(stale.map(() => false));

  await context.setOffline(false);
  publish(root, 'third');
  expect(await update(page)).toBe('installed');
  await context.setOffline(true);
  await activate(page);
  await expect.poll(() => page.evaluate(() => caches.keys())).toHaveLength(2);
  const kept = await page.evaluate(() => caches.keys());
  expect(kept.filter((key) => stale.includes(key))).toEqual([]);
  expect(
    await page.evaluate(async () =>
      (await fetch('/assets/lazy-second.js')).text(),
    ),
  ).toBe('second');
});
