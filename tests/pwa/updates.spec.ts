import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { libraryMiddleware } from '../../scripts/library-server.mjs';
import { pwaPlugin } from '../../scripts/pwa-plugin.mjs';

// Exercise the real build plugin with a small, mutable deployment.
function publish(root: string, version: string) {
  rmSync(join(root, 'assets'), { recursive: true, force: true });
  for (const dir of ['assets', 'vendor', 'catalog-art'])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'index.html'), `<body>${version}</body>`);
  writeFileSync(join(root, `assets/lazy-${version}.js`), version);
  writeFileSync(join(root, 'vendor/runtime.js'), version);
  writeFileSync(join(root, 'vendor/stable.js'), 'stable');
  writeFileSync(join(root, 'catalog-art/cover.webp'), 'cover');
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

test('only changed or damaged assets transfer and only activated builds serve chunks', async ({
  page,
  context,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'onlystory-update-'));
  const serve = libraryMiddleware(root, root);
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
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
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  }
});
