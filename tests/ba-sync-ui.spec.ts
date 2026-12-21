import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';

const capabilities = '**/api/ba/capabilities.json';
const unsupported =
  'Blue Archive sync needs the desktop app or an Onlystory library server.';

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript((data) => {
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
  }, data);
});

test('a browser on the library server can sync Blue Archive', async ({
  page,
}) => {
  await page.route(capabilities, (route) =>
    route.fulfill({ json: { blueArchiveSync: true } }),
  );
  const catalog = (url: URL) => url.pathname === '/api/ba/catalog';
  await page.route(catalog, (route) =>
    route.fulfill({ status: 502, json: { error: 'Catalog unavailable' } }),
  );
  await page.goto('/downloads/storage');
  const sync = page.getByRole('button', { name: 'Sync Blue Archive' });
  await expect(sync).toBeEnabled();
  await expect(page.getByText(unsupported, { exact: false })).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Import BA local folder' }),
  ).toBeEnabled();
  const [request] = await Promise.all([
    page.waitForRequest((request) => catalog(new URL(request.url()))),
    sync.click(),
  ]);
  expect(request.method()).toBe('GET');
  const url = new URL(request.url());
  expect(url.origin).toBe(new URL(page.url()).origin);
  expect(url.searchParams.get('url')).toBeTruthy();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Blue Archive sync error' }),
  ).toBeVisible();
  await expect(sync).toBeEnabled();
});

test('a static host with an HTML fallback still offers local import', async ({
  page,
}) => {
  await page.route(capabilities, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Onlystory</title>',
    }),
  );
  await page.goto('/downloads/storage');
  await expect(page.getByText(unsupported, { exact: false })).toBeVisible();
  const sync = page.getByRole('button', { name: 'Sync Blue Archive' });
  await expect(sync).toBeDisabled();
  await expect(sync).toHaveAccessibleDescription(/Onlystory library server/);
  await expect(
    page.getByRole('button', { name: 'Import BA local folder' }),
  ).toBeEnabled();
  await expect(
    page.getByRole('button', { name: 'Choose BA ExcelDB / packs' }),
  ).toBeEnabled();
});

test('desktop Blue Archive sync does not depend on the library server', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: { platform: 'linux' },
    });
  });
  let requested = false;
  await page.route(capabilities, (route) => {
    requested = true;
    return route.fulfill({ status: 404 });
  });
  await page.goto('/downloads/storage');
  await expect(
    page.getByRole('button', { name: 'Sync Blue Archive' }),
  ).toBeEnabled();
  await expect(page.getByText(unsupported, { exact: false })).toBeHidden();
  expect(requested).toBe(false);
});

test('split Blue Archive source rows survive reload alongside the slim fallback', async ({
  page,
}) => {
  const modulePath = '/src/downloads/user-catalog.ts';
  await page.goto('/downloads/storage');
  const ids = await page.evaluate(async (path) => {
    const { hydrateUserCatalog, upsertUserCatalog } = await import(path);
    await hydrateUserCatalog();
    const entries = Array.from({ length: 160 }, (_, i) => {
      const episodeId = 'ba-jp-test-' + i;
      return [
        episodeId,
        {
          kind: 'ba-live',
          episodeId,
          region: 'jp',
          group: i,
          cachedSource: { GroupId: i, content: [{ TextJp: 'chapter ' + i }] },
          cachedCharacters: { DataList: [] },
        },
      ] as const;
    });
    await upsertUserCatalog({ recipes: Object.fromEntries(entries) });
    return entries.map(([id]) => id);
  }, modulePath);
  await page.reload();
  const restored = await page.evaluate(
    async ({ modulePath, ids }) => {
      const { hydrateUserCatalog } = await import(modulePath);
      const { recipes } = await hydrateUserCatalog();
      return ids.map((id) => recipes[id]?.cachedSource?.content[0]?.TextJp);
    },
    { modulePath, ids },
  );
  expect(restored).toEqual(ids.map((_, i) => 'chapter ' + i));
});
