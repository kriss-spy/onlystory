import { expect, test } from '@playwright/test';

const modulePath = '/src/downloads/user-catalog.ts';

test.beforeEach(async ({ context, page }) => {
  // Isolate the storage module from startup sync and the app's own listeners.
  await context.route('**/catalog-probe', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await page.goto('/catalog-probe');
});

test('sync after hydration patches one game and keeps another tab’s source batches', async ({
  page,
  context,
}) => {
  const add = async (start: number) => {
    const path = '/src/downloads/user-catalog.ts';
    const catalog = await import(path);
    await catalog.hydrateUserCatalog();
    const recipes = Array.from({ length: 128 }, (_, i) => {
      const group = start + i;
      const episodeId = 'ba-jp-' + group;
      return [
        episodeId,
        {
          kind: 'ba-live',
          episodeId,
          group,
          region: 'jp',
          cachedSource: {
            GroupId: group,
            content: [{ TextJp: 'chapter ' + group }],
          },
        },
      ];
    });
    await catalog.upsertUserCatalog({ recipes: Object.fromEntries(recipes) });
  };
  await page.evaluate(add, 0);
  const stale = await context.newPage();
  await stale.goto('/catalog-probe');
  await stale.evaluate(async (path) => {
    const catalog = await import(path);
    await catalog.hydrateUserCatalog();
  }, modulePath);
  await page.evaluate(add, 128);
  await page.evaluate(async (path) => {
    const catalog = await import(path);
    await catalog.setGameSyncState('ba', {
      lastSyncedAt: '2026-01-01',
      discoveredCount: 256,
    });
  }, modulePath);

  const changes = await stale.evaluate(async (path) => {
    const catalog = await import(path);
    const keys: IDBValidKey[] = [];
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      keys.push(key!);
      return put.call(this, value, key);
    };
    let notifications = 0;
    catalog.subscribeUserCatalog(() => notifications++);
    const revision = catalog.getUserCatalogRevision();
    await catalog.setGameSyncState('pjsk', {
      lastSyncedAt: '2026-01-02',
      discoveredCount: 0,
    });
    const local = JSON.parse(
      localStorage.getItem(catalog.USER_CATALOG_STORAGE_KEY)!,
    );
    localStorage.clear();
    return {
      keys,
      notifications,
      revisions: catalog.getUserCatalogRevision() - revision,
      fallbackRecipes: Object.keys(local.recipes).length,
      sync: local.syncState,
    };
  }, modulePath);
  expect(changes).toMatchObject({
    keys: ['snapshot'],
    notifications: 1,
    revisions: 1,
    fallbackRecipes: 256,
    sync: {
      ba: { lastSyncedAt: '2026-01-01' },
      pjsk: { lastSyncedAt: '2026-01-02' },
    },
  });
  await stale.reload();
  const restored = await stale.evaluate(async (path) => {
    const catalog = await import(path);
    const { recipes, syncState } = await catalog.hydrateUserCatalog();
    return {
      syncState,
      rows: Array.from(
        { length: 256 },
        (_, i) => recipes['ba-jp-' + i]?.cachedSource?.content[0]?.TextJp,
      ),
    };
  }, modulePath);
  expect(restored.syncState).toEqual(changes.sync);
  expect(restored.rows).toEqual(
    Array.from({ length: 256 }, (_, i) => 'chapter ' + i),
  );
});

test('a timestamp retries additions from an aborted catalog transaction', async ({
  page,
}) => {
  await page.evaluate(async (path) => {
    const catalog = await import(path);
    await catalog.setGameSyncState('pjsk', {
      lastSyncedAt: '2026-01-01',
      discoveredCount: 0,
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const result = put.call(this, value, key);
      if (key === catalog.USER_CATALOG_KEY) this.transaction.abort();
      return result;
    };
    await catalog.upsertUserCatalog({
      recipes: {
        added: {
          kind: 'ba-local',
          cachedSource: { GroupId: 1, content: [{ TextJp: 'unsaved' }] },
        },
      },
    });
    IDBObjectStore.prototype.put = put;
    await catalog.setGameSyncState('pjsk', {
      lastSyncedAt: '2026-01-02',
      discoveredCount: 0,
    });
    localStorage.clear();
  }, modulePath);
  await page.reload();
  const restored = await page.evaluate(async (path) => {
    const catalog = await import(path);
    const { recipes, syncState } = await catalog.hydrateUserCatalog();
    return [
      recipes.added?.cachedSource?.content[0]?.TextJp,
      syncState.pjsk?.lastSyncedAt,
    ];
  }, modulePath);
  expect(restored).toEqual(['unsaved', '2026-01-02']);
});
