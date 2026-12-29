import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';
import { readFileSync } from 'node:fs';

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

test('a saved JP sync adds to the bundled collections on startup', async ({
  page,
}) => {
  const library: { collectionId: string }[] = JSON.parse(
    readFileSync('scripts/ba-library.json', 'utf8'),
  );
  const bundled = new Set(library.map((story) => story.collectionId));
  await page.addInitScript(() => {
    localStorage.setItem(
      'onlystory.user-catalog.v1',
      JSON.stringify({
        version: 1,
        episodes: [
          {
            id: 'ba-jp-99999999',
            game: 'ba',
            collectionId: 'ba-jp-event-99999999',
            category: 'Event',
            origin: 'game',
            story: 'Synced event',
            title: 'Synced story',
            order: 1,
            date: '2099-01-01',
            assets: [],
            capabilities: [],
            nodes: [],
            textLocales: ['ja'],
            description: '',
            minutes: 1,
            availability: 'remote',
            acquisition: 'ba-live-v1',
          },
        ],
        syncState: {
          ba: { region: 'jp', version: 'JP 1.76', discoveredCount: 1 },
        },
      }),
    );
  });
  await page.goto('/games/ba');
  await expect(page.getByText('Synced event', { exact: true })).toBeVisible();
  await expect(
    page.locator('.catalog-content-heading [role=status]'),
  ).toHaveText(String(bundled.size + 1));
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

test('mixed desktop sync reports the BA snapshot and failed game alongside successful additions', async ({
  page,
}) => {
  await page.addInitScript(
    (version) => {
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          syncState: {
            ba: {
              region: 'jp',
              version: `JP snapshot ${version}`,
              lastSyncedAt: '2026-12-01T00:00:00Z',
            },
          },
        }),
      );
      Object.defineProperty(window, 'onlystoryDesktop', {
        value: {
          platform: 'linux',
          fetchAllowlisted: async () => {
            throw new Error('HTTP 404');
          },
          extractBaCatalog: async () => {
            const scans = Number(sessionStorage.getItem('baScans') ?? 0);
            sessionStorage.setItem('baScans', String(scans + 1));
            return {
              groupRows: [],
              allGroupIds: [],
              characters: [],
              localizeEntries: [],
              modes: [],
              eventSeasons: [],
              eventScenarios: [],
              backgrounds: [],
              bgm: [],
              transitions: [],
              totalGroupsInDb: 0,
            };
          },
        },
      });
    },
    JSON.parse(readFileSync('scripts/ba-jp-schema-1.73.json', 'utf8'))
      .gameVersion,
  );
  const event = {
    id: 988,
    name: 'New event',
    assetbundleName: 'event_988',
    startAt: Date.UTC(2026, 0, 1),
    unit: 'idol',
  };
  const story = {
    id: 988,
    eventId: 988,
    assetbundleName: 'event_988',
    eventStoryEpisodes: [
      {
        id: 98801,
        episodeNo: 1,
        title: 'New episode',
        scenarioId: 'event_988_01',
      },
    ],
  };
  await page.route(
    'https://raw.githubusercontent.com/Sekai-World/**',
    (route) => {
      const file = route.request().url().split('/').at(-1);
      return route.fulfill({
        json:
          file === 'events.json'
            ? [event]
            : file === 'eventStories.json'
              ? [story]
              : [],
      });
    },
  );
  await page.goto('/downloads/storage');
  await page
    .getByRole('button', { name: 'Check for updates', exact: true })
    .click();
  const indicator = page.locator('.sync-status-button');
  await expect(indicator).toHaveAttribute('data-sync-status', 'error');
  expect(await page.evaluate(() => sessionStorage.getItem('baScans'))).toBe(
    '1',
  );
  await expect(indicator).toContainText('+1');
  const summary = page.locator('.sync-status-summary');
  const toast = page.locator('.toast');
  for (const text of [
    'Project SEKAI added 1 story',
    'JP snapshot',
    'live version unavailable',
    "Girls' Frontline 1 sync failed",
  ]) {
    await expect(summary).toContainText(text);
    await expect(toast).toContainText(text);
    await expect(indicator).toHaveAttribute('title', new RegExp(text));
  }
  await expect(
    page.getByText(/This Blue Archive snapshot may omit/),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Sync Blue Archive', exact: true })
    .click();
  await expect(indicator).toHaveAttribute('data-sync-status', 'snapshot');
  expect(await page.evaluate(() => sessionStorage.getItem('baScans'))).toBe(
    '2',
  );
  await expect(toast).toContainText('live version unavailable');
  await expect(summary).not.toContainText(/up to date|Frontline|SEKAI/);
});
