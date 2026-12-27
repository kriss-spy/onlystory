import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';
import library from '../scripts/ba-library.json' with { type: 'json' };

// Recreate the pre-fix live snapshot, including its numeric event labels.
test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const episodes = library
    .filter((item) =>
      [10003005, 10016120, 41010, 10031020, 10031030, 32180].includes(
        item.group,
      ),
    )
    .map((item) => ({
      game: 'ba',
      id: 'ba-jp-' + item.group,
      collectionId: item.collectionId,
      category: item.category,
      date: item.date,
      order: item.order,
      title: item.title,
      story:
        item.category === 'Event'
          ? 'Event ' + item.collectionId.split('-').at(-1)
          : item.story,
      textLocales: ['ja'],
      origin: 'game',
      acquisition: 'ba-live-v1',
      description: 'Live catalog discovery',
      availability: 'remote',
      nodes: [],
      assets: [],
      capabilities: [],
    }));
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
          syncState: {},
        }),
      );
    },
    { data, episodes },
  );
});

test('saved live catalogs explain matches and open matching stories', async ({
  page,
}) => {
  await page.goto('/games/ba');
  const input = page.getByRole('searchbox', { name: 'Search events' });
  const results = page.locator('.event-row');
  await expect(input).toHaveAttribute('spellcheck', 'false');
  await input.fill('rabbit');
  await expect(page.getByLabel('Event order')).toHaveValue('relevance');
  await expect(results.first().locator('h2')).toContainText('RABBIT');
  const mention = results.filter({ hasText: 'Get Set, Go' });
  await expect(mention.locator('.catalog-match')).toContainText('RABBIT');
  await mention.getByRole('link').click();
  await expect(page.getByLabel('Search stories')).toHaveValue('rabbit');
  await expect(page.locator('[data-story-id="ba-jp-10016120"]')).toBeVisible();
  await page.goBack();
  await expect(input).toHaveValue('rabbit');
  await input.fill('summer');
  await expect(results.first()).toContainText("Hina's Summer Break!");
  await input.fill('hina');
  await expect(results.first()).toContainText("Hina's Summer Break!");
  const speakers = results.filter({ hasText: 'Featuring Hina' });
  await expect(speakers.first()).toBeVisible();
  await speakers.first().getByRole('link').click();
  await expect(page.getByLabel('Search stories')).toHaveValue('hina');
  await expect(page.locator('[data-story-id="ba-jp-10031020"]')).toBeVisible();
});

test('search preserves manual ordering, filters, table layout and URL state', async ({
  page,
}) => {
  await page.goto('/games/ba?q=summer&view=installed');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByLabel('Search events')).toHaveValue('summer');
  await page.getByLabel('Event order').selectOption('title');
  await page.getByLabel('Collection layout').selectOption('table');
  await page.reload();
  await expect(page.getByLabel('Event order')).toHaveValue('title');
  await expect(page.locator('table .catalog-match').first()).toContainText(
    'Summer',
  );
  await page.getByLabel('Search events').fill('nothingshouldmatchthis');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByLabel('Search events')).toHaveValue('');
  await expect(page.getByLabel('Event order')).toHaveValue('title');
});

test('continue reading follows save, language and read status changes in place', async ({
  page,
}) => {
  await page.goto('/games/ba?q=summer');
  const resume = page.locator('.catalog-resume');
  const routes = page.getByRole('link', { name: 'Reading routes' });
  await expect(routes).toHaveAttribute('href', '/games/ba/routes/chronology');
  await expect(resume).toHaveCount(0);
  await page.evaluate(() => {
    const key = 'onlystory.v1';
    const data = JSON.parse(localStorage.getItem(key)!);
    for (const [index, episodeId] of [
      'ba-jp-41010',
      'ba-jp-10003005',
    ].entries()) {
      data.saves[episodeId] = {
        episodeId,
        updatedAt: new Date(index).toISOString(),
        frames: [{ node: 'saved:2', answers: {} }],
        seen: [],
        route: index ? 'main' : 'chronology',
      };
    }
    const newValue = JSON.stringify(data);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(
      new StorageEvent('storage', { key, newValue, storageArea: localStorage }),
    );
  });
  const latest = '/read/ba/ba-jp-10003005?route=main&line=saved%3A2';
  await expect(resume).toHaveAttribute('href', latest);
  await expect(routes).toHaveAttribute('href', '/games/ba/routes/main');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page.getByLabel('Catalog language', { exact: true }).selectOption('en');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(resume).toContainText('The Head Prefect Needs a Break');
  const actions = page
    .locator('.event-row')
    .filter({ has: page.locator('a[href*="ba-jp-event-804"]') })
    .locator('.actions-trigger');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Mark read' }).click();
  await expect(resume).toHaveAttribute(
    'href',
    '/read/ba/ba-jp-41010?route=chronology&line=saved%3A2',
  );
  await expect(routes).toHaveAttribute('href', '/games/ba/routes/chronology');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Mark unread' }).click();
  await expect(resume).toHaveAttribute('href', latest);
});

test('school totals span filters and refresh across catalog routes', async ({
  page,
}) => {
  await page.goto('/games/ba?school=gehenna');
  const school = page.getByRole('combobox', { name: 'School', exact: true });
  const option = school.locator('option[value="gehenna"]');
  const status = page.locator('.catalog-content-heading [role=status]');
  await expect(status).toHaveText(/^[1-9]/);
  const total = await status.innerText();
  await expect(option).toHaveText(`Gehenna (${total})`);
  await school.selectOption('srt');
  await expect(
    page.locator('a[href*="ba-jp-main-series1-v4-c1"]').first(),
  ).toBeVisible();
  await expect(option).toHaveText(`Gehenna (${total})`);
  const navigate = (url: string) =>
    page.evaluate((url) => {
      history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, url);
  await navigate('/games/ba?examples=1&school=gehenna');
  await expect(option).toHaveText('Gehenna (0)');
  await expect(
    page.getByText('No imported stories for this school', { exact: true }),
  ).toBeVisible();
  await navigate('/games/unknown');
  await expect(page.getByText('Game not found', { exact: true })).toBeVisible();
  await navigate('/games/ba');
  await expect(option).toHaveText(`Gehenna (${total})`);
});
