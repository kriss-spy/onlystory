import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';

const old = '/private/old.bin';
const target =
  '/private/shared/' +
  createHash('sha256').update('media').digest('hex') +
  '.bin';
const index = '/private/shared/index.json';

test.beforeEach(async ({ context }) => {
  // Load only the storage modules so app startup doesn't trigger extra refreshes.
  await context.route('**/storage-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
});

for (const mode of [
  'normal',
  'missing',
  'blocked publisher',
  'blocked importer',
]) {
  test(`a stalled index body admits another window’s import and waits for publication (${mode})`, async ({
    page,
    context,
  }) => {
    const other = await context.newPage();
    if (mode === 'missing')
      await context.addInitScript(() => {
        Reflect.deleteProperty(window, 'BroadcastChannel');
      });
    if (mode === 'blocked publisher' || mode === 'blocked importer') {
      const blocked = mode === 'blocked publisher' ? page : other;
      await blocked.addInitScript(() => {
        Object.defineProperty(window, 'BroadcastChannel', {
          value: class {
            constructor() {
              throw new DOMException('blocked', 'SecurityError');
            }
          },
        });
      });
    }
    await checkStalledImport(page, other);
  });
}

test('a full localStorage still allows notification over BroadcastChannel', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await checkStalledImport(page, await context.newPage());
});

async function checkStalledImport(page: Page, other: Page) {
  await Promise.all([page.goto('/storage-test'), other.goto('/storage-test')]);
  await other.route('**' + old, (route) => route.fulfill({ body: 'media' }));
  await page.evaluate(
    async ({ old, target }) => {
      const module = '/src/media-storage.ts';
      const { migrateMediaCache } = await import(module);
      const body = new ReadableStream({
        start(controller) {
          const bytes = new TextEncoder().encode(
            JSON.stringify({ version: 1, aliases: { [old]: target } }),
          );
          controller.enqueue(bytes.slice(0, 1));
          (window as any).finish = () => {
            controller.enqueue(bytes.slice(1));
            controller.close();
          };
        },
      });
      window.fetch = async () =>
        new Response(body, { headers: { 'Content-Type': 'application/json' } });
      (window as any).migration = migrateMediaCache();
      (window as any).reading = () => body.locked;
    },
    { old, target },
  );
  await expect
    .poll(() => page.evaluate(() => (window as any).reading()))
    .toBe(true);
  const importPath = await other.evaluate(async (old) => {
    const locks = '/src/media-lock.ts',
      storage = '/src/media-storage.ts';
    const { acquireLibraryLock } = await import(locks);
    const { downloadAsset, canonicalMediaPath, MEDIA_CACHE } = await import(
      storage
    );
    const signal = new AbortController().signal;
    (window as any).release = await acquireLibraryLock(signal);
    const cache = await caches.open(MEDIA_CACHE);
    await downloadAsset(cache, old, signal, () => {});
    return canonicalMediaPath(cache, old);
  }, old);
  expect(importPath).toBe(old);
  await page.evaluate(() => (window as any).finish());
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(
          (lock) =>
            lock.name === 'onlystory:media-library' &&
            lock.mode === 'exclusive',
        ),
      ),
    )
    .toBe(true);
  expect(
    await other.evaluate(
      async (index) =>
        !!(await (await caches.open('onlystory.media.v1')).match(index)),
      index,
    ),
  ).toBe(false);
  await other.evaluate(() => (window as any).release());
  await page.evaluate(() => (window as any).migration);
  await expect
    .poll(() =>
      other.evaluate(async (old) => {
        const module = '/src/media-storage.ts';
        const { matchMedia, canonicalMediaPath, MEDIA_CACHE } = await import(
          module
        );
        const cache = await caches.open(MEDIA_CACHE);
        return [
          !!(await cache.match(old)),
          await canonicalMediaPath(cache, old),
          await (await matchMedia(cache, old))?.text(),
        ];
      }, old),
    )
    .toEqual([false, target, 'media']);
}

test('concurrent windows fetch and publish refreshes in order', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await Promise.all([page.goto('/storage-test'), other.goto('/storage-test')]);
  let requests = 0;
  let resume!: () => void;
  const first = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await context.route('**' + index, async (route) => {
    const n = ++requests;
    if (n === 1) await first;
    await route.fulfill({ json: { version: 1, aliases: { [old]: '/v' + n } } });
  });
  const refresh = async () => {
    const module = '/src/media-storage.ts';
    const { migrateMediaCache } = await import(module);
    await migrateMediaCache();
  };
  const earlier = page.evaluate(refresh);
  await expect.poll(() => requests).toBe(1);
  const later = other.evaluate(refresh);
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await navigator.locks.query()).pending?.some(
          (lock) => lock.name === 'onlystory:media-index-refresh',
        ),
      ),
    )
    .toBe(true);
  expect(requests).toBe(1);
  resume();
  await Promise.all([earlier, later]);
  expect(requests).toBe(2);
  expect(
    await page.evaluate(
      async (index) =>
        (await (await caches.open('onlystory.media.v1')).match(index))?.json(),
      index,
    ),
  ).toEqual({ version: 1, aliases: { [old]: '/v2' } });
});

test('offline republication updates a cached alias without reparsing for each miss', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await context.addInitScript(() => {
    Reflect.deleteProperty(window, 'BroadcastChannel');
  });
  await Promise.all([page.goto('/storage-test'), other.goto('/storage-test')]);
  await page.route('**' + index, (route) =>
    route.fulfill({ json: { version: 1, aliases: { [old]: '/first' } } }),
  );
  const refresh = async () => {
    const module = '/src/media-storage.ts';
    await (await import(module)).migrateMediaCache();
  };
  await page.evaluate(refresh);
  const resolve = async (old: string) => {
    const module = '/src/media-storage.ts';
    const { canonicalMediaPath, MEDIA_CACHE } = await import(module);
    return canonicalMediaPath(await caches.open(MEDIA_CACHE), old);
  };
  expect(await other.evaluate(resolve, old)).toBe('/first');
  await page.evaluate(
    async ({ index, old, target }) => {
      const cache = await caches.open('onlystory.media.v1');
      await cache.put(
        index,
        Response.json({ version: 1, aliases: { [old]: target } }),
      );
    },
    { index, old, target },
  );
  await page.route('**' + index, (route) =>
    route.abort('internetdisconnected'),
  );
  await page.evaluate(refresh);
  await expect.poll(() => other.evaluate(resolve, old)).toBe(target);
  const reads = await other.evaluate(
    async ({ index, old }) => {
      const module = '/src/media-storage.ts';
      const { matchMedia, MEDIA_CACHE } = await import(module);
      const cache = await caches.open(MEDIA_CACHE);
      const match = cache.match.bind(cache);
      let reads = 0;
      cache.match = (key, options) => {
        if (key === index) reads++;
        return match(key, options);
      };
      for (let i = 0; i < 20; i++) await matchMedia(cache, old);
      return reads;
    },
    { index, old },
  );
  expect(reads).toBe(0);
});

test('if both notifications fail, the verified original stays readable until a later refresh', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'BroadcastChannel');
  });
  await page.goto('/storage-test');
  await page.route('**' + index, (route) =>
    route.fulfill({ json: { version: 1, aliases: { [old]: target } } }),
  );
  const result = await page.evaluate(
    async ({ old, target }) => {
      const module = '/src/media-storage.ts';
      const { migrateMediaCache, MEDIA_CACHE } = await import(module);
      const cache = await caches.open(MEDIA_CACHE);
      await cache.put(old, new Response('media'));
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = () => {
        throw new Error('full');
      };
      await migrateMediaCache();
      Storage.prototype.setItem = setItem;
      const original = await (await cache.match(old))?.text();
      const copy = await (await cache.match(target))?.text();
      await migrateMediaCache();
      return [original, copy, !!(await cache.match(old))];
    },
    { old, target },
  );
  expect(result).toEqual(['media', 'media', false]);
});
