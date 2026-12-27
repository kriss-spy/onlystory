import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';

test.beforeEach(async ({ context }) => {
  // Keep migration from adding a developer's private alias index to the totals.
  await context.route('**/private/shared/index.json', (route) =>
    route.fulfill({ status: 404 }),
  );
  const data = emptyData();
  Object.assign(data.preferences, { autoSyncOnStartup: false, textSpeed: 0 });
  data.installed['gfl2-1'] = true;
  data.installations = {
    'gfl2-1': { files: [], voices: ['ja', 'zh-CN'] },
  };
  await context.addInitScript((data) => {
    if (localStorage.getItem('onlystory.v1')) return;
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
    localStorage.setItem(
      'onlystory.download-history.v1:gfl2-1',
      JSON.stringify([
        { episodeId: 'gfl2-1', status: 'complete', bytes: 0, total: 0 },
      ]),
    );
  }, data);
});

test('reading in another tab updates the resume link without rechecking media', async ({
  page,
  context,
}) => {
  const reader = await context.newPage();
  await reader.goto('/read/gfl2/gfl2-1?line=arrival');
  const next = reader.getByRole('button', {
    name: 'Next passage',
    exact: true,
  });
  await expect(next).toBeVisible();
  await reader.evaluate(async () => {
    const cache = await caches.open('onlystory.media.v1');
    await cache.put('/private/usage-test', new Response('x'.repeat(1000)));
  });
  await page.goto('/downloads/storage');
  await expect(page.locator('.storage-usage h2')).toHaveText(
    '1 KB cached media',
  );
  const reads = await page.evaluateHandle(() => {
    const count = { matches: 0 };
    const match = Cache.prototype.match;
    Cache.prototype.match = function (request, options) {
      if (
        request instanceof Request &&
        request.url.endsWith('/private/usage-test')
      )
        count.matches++;
      return match.call(this, request, options);
    };
    return count;
  });
  await next.click();
  await expect(reader).toHaveURL(/line=signal/);
  await next.click();
  await expect(reader).toHaveURL(/line=decision/);
  // Stay in the same document so only the store's cross-tab listener can update this link.
  await page.getByRole('link', { name: 'Queue', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Read story' })).toHaveAttribute(
    'href',
    /line=decision/,
  );
  expect(await reads.evaluate((count) => count.matches)).toBe(0);
});

test('storage follows remote inventory changes, repairs and removals', async ({
  page,
  context,
}) => {
  await page.goto('/downloads/storage');
  const usage = page.locator('.storage-usage h2');
  await expect(usage).toHaveText('0 KB cached media');
  const writer = await context.newPage();
  await writer.goto('/bookmarks');
  await writer.evaluate(async () => {
    const cache = await caches.open('onlystory.media.v1');
    await cache.put('/private/usage-test', new Response('x'.repeat(1000)));
    const data = JSON.parse(localStorage.getItem('onlystory.v1')!);
    data.installations['gfl2-1'].files = ['/private/usage-test'];
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
  });
  await expect(usage).toHaveText('1 KB cached media');
  // A repair or a failed retry can change bytes without changing the inventory.
  for (const [status, bytes] of [
    ['failed', 2000],
    ['complete', 3000],
  ] as const) {
    await writer.evaluate(
      async ({ status, bytes }) => {
        const cache = await caches.open('onlystory.media.v1');
        await cache.put('/private/usage-test', new Response('x'.repeat(bytes)));
        localStorage.setItem(
          'onlystory.download-history.v1:gfl2-1',
          JSON.stringify([
            {
              episodeId: 'gfl2-1',
              status,
              bytes,
              total: 3000,
              finishedAt: Date.now(),
            },
          ]),
        );
      },
      { status, bytes },
    );
    await expect(usage).toHaveText(`${bytes / 1000} KB cached media`);
  }
  await writer.evaluate(async () => {
    const cache = await caches.open('onlystory.media.v1');
    await cache.delete('/private/usage-test');
    const data = JSON.parse(localStorage.getItem('onlystory.v1')!);
    data.installed['gfl2-1'] = false;
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
  });
  await expect(usage).toHaveText('0 KB cached media');
});

test('a failed cache scan can retry on the next snapshot or explicit refresh', async ({
  page,
  context,
}) => {
  await page.goto('/downloads/storage');
  const usage = page.locator('.storage-usage');
  await expect(usage).toContainText('0 KB cached media');
  const writer = await context.newPage();
  await writer.goto('/bookmarks');
  const fail = () =>
    page.evaluate(async () => {
      const cache = await caches.open('onlystory.media.v1');
      await cache.put('/private/usage-test', new Response('x'.repeat(1000)));
      const match = Cache.prototype.match;
      Cache.prototype.match = function (request, options) {
        if (
          request instanceof Request &&
          request.url.endsWith('/private/usage-test')
        ) {
          Cache.prototype.match = match;
          return Promise.reject(new Error('Temporary cache error'));
        }
        return match.call(this, request, options);
      };
      window.dispatchEvent(new Event('onlystory:storage-changed'));
    });
  await fail();
  await expect(usage).toContainText('Size unavailable');
  await writer.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('onlystory.v1')!);
    data.readStatus['gfl2-1'] = { read: true, updatedAt: Date.now() };
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
  });
  await expect(usage).toContainText('1 KB cached media');
  await fail();
  await expect(usage).toContainText('Size unavailable');
  await page.evaluate(() =>
    window.dispatchEvent(new Event('onlystory:storage-changed')),
  );
  await expect(usage).toContainText('1 KB cached media');
});
