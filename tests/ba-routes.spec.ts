import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  await page.route('**/onlystory-local-library.json', (route) =>
    route.fulfill({ status: 404 }),
  );
  Object.assign(data.preferences, {
    autoSyncOnStartup: false,
    layout: 'text',
    textSpeed: 0,
    autoDelay: 0.5,
    catalogLocale: 'en',
  });
  // Use Global IDs so the JP catalog in release builds cannot shadow the test stories.
  const episodes = [
    102205, 102210, 10019005, 10019010, 10019085, 90002100, 10052010, 10052175,
    90002210, 10052180,
  ].map((group) => {
    const id = 'ba-gl-' + group;
    const story = group < 10000000 ? 'Main' : 'Event';
    if (group !== 10052180) data.installed[id] = true;
    return {
      id,
      game: 'ba',
      title: 'Test ' + group,
      story,
      collectionId: 'test-' + story,
      category: 'Main story',
      order: group,
      date: '',
      minutes: 1,
      description: '',
      availability: 'available',
      origin: 'game',
      textLocales: ['ja'],
      assets: [],
      capabilities: [],
      nodes: [],
      acquisition: 'ba-live-v1',
      entryNodeId: group + ':0',
      content: {
        url: '/private/ba-gl/' + group + '/chapter.json',
        count: 2,
        format: 'ba-text-v1',
      },
    };
  });
  await page.addInitScript(
    ({ data, episodes }) => {
      if (!localStorage.getItem('onlystory.v1'))
        localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          episodes,
          recipes: {},
          covers: {},
          syncState: {
            ba: {
              region: 'gl',
              discoveredCount: episodes.length,
              lastSyncedAt: new Date().toISOString(),
            },
          },
        }),
      );
    },
    { data, episodes },
  );
  await page.route('**/private/ba-gl/*/chapter.json', (route) => {
    const group = new URL(route.request().url()).pathname.split('/')[3];
    const entryNodeId = group + ':0';
    return route.fulfill({
      json: {
        version: 1,
        id: 'ba-gl-' + group,
        entryNodeId,
        format: 'ba-text-v1',
        nodes: ['0', 'end'].map((row, index) => ({
          id: group + ':' + row,
          kind: index ? 'end' : 'text',
          speaker: 'Test',
          text: { ja: 'Line ' + row, en: '', 'zh-CN': '' },
          scene: { background: 'platform', actors: [] },
          source: { row: 0, script: group, contentId: Number(group), index },
          next: index ? undefined : group + ':end',
        })),
      },
    });
  });
});

test('a selected route crosses collections and keeps ordinary reading independent', async ({
  page,
}) => {
  await page.goto('/games/ba');
  await page.getByRole('link', { name: 'Reading routes' }).click();
  await expect(
    page.getByRole('link', { name: 'Community guide' }),
  ).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search stories' }).fill('102205');
  await page.locator('[data-story-id="ba-gl-102205"]').click();
  await page.getByRole('button', { name: 'Next passage' }).click();
  await page.reload();
  await page.locator('.episode-end .text-link').click();
  await expect(page).toHaveURL(/10019005\?.*route=chronology/);
  await page.locator('.reader-header a[href*="at=10019005"]').click();
  await expect(page.locator('[data-story-id="ba-gl-10019005"]')).toBeVisible();
  await page.goto('/read/ba/ba-gl-10019085?route=main');
  await page.getByRole('button', { name: 'Fast-forward', exact: true }).click();
  await expect(page).toHaveURL(/102210\?.*route=main/);
  await page.goto('/read/ba/ba-gl-102205');
  await expect(page.locator('.episode-end .text-link')).toHaveAttribute(
    'href',
    /102210$/,
  );
});

test('auto reading continues into Steel Continent then stops at a missing story', async ({
  page,
}) => {
  await page.goto('/read/ba/ba-gl-90002100?route=chronology');
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await expect(page).toHaveURL(/10052010\?.*route=chronology/);
  // The last replay leads back to an EX group absent from both regions.
  await page.goto('/read/ba/ba-gl-10052175?route=chronology');
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await expect(page.locator('.episode-end .text-link')).toContainText(
    'Not in catalog',
  );
  await page.goto('/read/ba/ba-gl-90002210?route=main');
  await page.getByRole('button', { name: 'Next passage' }).click();
  await page.getByRole('button', { name: 'Next section' }).click();
  await page.getByRole('link', { name: 'Import & Read' }).click();
  await page.getByRole('button', { name: 'Import & Read' }).waitFor();
  await expect(page).toHaveURL(/downloads\/ba-gl-10052180/);
});

test('narrow route picker, source, search and direct links', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto('/games/ba/routes/chronology');
  await page.locator('.route-toggle').click();
  await expect(
    page.getByRole('heading', { name: 'Main story + linked events' }),
  ).toBeVisible();
  await expect(page.locator('.route-source')).toContainText('JP scenario');
  await page
    .getByRole('searchbox', { name: 'Search stories' })
    .fill('Decagrammaton');
  await expect(page.locator('[data-story-id="ba-gl-90002100"]')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
});
