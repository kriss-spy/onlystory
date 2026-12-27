import { expect, test } from '@playwright/test';

test('large offline cleanup uses request identity and deletes only original candidates present at the scan', async ({
  page,
  context,
}) => {
  await page.route('**/catalog-probe', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><base href="/chapters/">',
    }),
  );
  await page.goto('/catalog-probe');
  const path = '/src/downloads/user-catalog.ts';
  await page.evaluate(async (path) => {
    await import(path);
  }, path);
  await context.setOffline(true);
  const result = await page.evaluate(async (path) => {
    const catalog = await import(path);
    const cache = await caches.open('onlystory.media.v1');
    const kept = [
      '/shared',
      '/installed',
      '/text?v=2',
      'https://other.test/scene',
      '/unrelated',
    ];
    for (const url of [
      ...kept,
      '/chapters/a%20b?v=1#cached',
      '/old',
      '/recipe',
    ])
      await cache.put(url, new Response('cached'));
    await cache.put(
      new Request('/variant', { headers: { 'X-Language': 'ja' } }),
      new Response('cached', { headers: { Vary: 'X-Language' } }),
    );
    const assets = [
      ...Array.from({ length: 300 }, (_, i) => '/missing/' + i),
      '/shared',
      '/installed',
      '/text?v=1',
      '/scene',
      './dir/../a b?v=1#requested',
      '/chapters/a%20b?v=1#alias',
      '/variant',
      '/old',
      '/late',
    ];
    await catalog.upsertUserCatalog({
      episodes: [
        { id: 'removed', assets },
        { id: 'kept', assets: ['/shared'] },
      ],
      recipes: {
        removed: { kind: 'ba-live', contentUrl: '/recipe', sceneUrl: '/scene' },
      },
    });

    const { keys, delete: remove } = Cache.prototype;
    const calls: RequestInfo[] = [];
    let scans = 0;
    Cache.prototype.keys = async function (...args) {
      scans++;
      const snapshot = await keys.apply(this, args);
      // Another cache handle completes an install and removes an old entry
      // between enumeration and deletion.
      await cache.put('/late', new Response('new'));
      await remove.call(cache, '/old');
      return snapshot;
    };
    Cache.prototype.delete = function (url, ...args) {
      calls.push(url);
      return remove.call(this, url, ...args);
    };
    const removal = await catalog.removeUserEpisodes(['removed'], {
      keepUrls: new Set(['/installed']),
    });
    const remaining = (await keys.call(cache))
      .map((request) => request.url)
      .sort();
    return {
      removal,
      scans,
      calls,
      remaining,
      expected: [...kept, '/variant', '/late']
        .map((url) => new Request(url).url)
        .sort(),
    };
  }, path);
  expect(result.scans).toBe(1);
  expect(result.calls).toEqual([
    './dir/../a b?v=1#requested',
    '/chapters/a%20b?v=1#alias',
    '/variant',
    '/old',
    '/recipe',
  ]);
  expect(result.removal).toEqual({
    removedIds: ['removed'],
    deletedCacheEntries: 2,
  });
  expect(result.remaining).toEqual(result.expected);
});
