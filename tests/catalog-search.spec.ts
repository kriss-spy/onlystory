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
