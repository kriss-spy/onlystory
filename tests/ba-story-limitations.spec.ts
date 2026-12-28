import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

const collection = 'ba-gl-warning-fixture';
const soundtrack = 'ba-gl-10000005';
const route = '/games/ba/events/' + collection;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ({ data, collection, ids }) => {
      if (localStorage.getItem('onlystory.v1')) return;
      data.preferences.autoSyncOnStartup = false;
      const episodes = ids.map((id, i) => ({
        id,
        game: 'ba',
        story: 'Limitations',
        title: 'Story ' + i,
        category: 'Event',
        collectionId: collection,
        origin: 'game',
        availability: 'remote',
        order: i + 1,
        minutes: 1,
        description: '',
        date: '',
        nodes: [],
        assets: [],
        capabilities: [],
        acquisition: 'ba-live-v1',
        dynamicSource: { kind: 'ba-live' },
        content: {
          format: 'ba-text-v1',
          url: '/private/ba-gl/' + id + '/chapter.json',
          count: 1,
        },
        entryNodeId: 'start',
      }));
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({ version: 1, episodes, recipes: {} }),
      );
    },
    {
      data: emptyData(),
      collection,
      ids: [
        soundtrack,
        'ba-gl-10000090',
        'ba-gl-13290',
        'ba-gl-10019010',
        'ba-gl-52010',
      ],
    },
  );
});

test('lists specific issues and shows original filenames before download or reading', async ({
  page,
}) => {
  await page.goto(route);
  const row = (id: string) =>
    page.locator('[data-story-id="' + id + '"] .story-card-link');
  await expect(row(soundtrack)).toContainText('Movie audio missing');
  await expect(row('ba-gl-10000090')).toBeVisible();
  await expect(row('ba-gl-10000090').locator('.story-caution')).toHaveCount(0);
  await expect(row('ba-gl-13290')).toContainText(
    'Missing cutscene · Movie audio missing',
  );
  await expect(row('ba-gl-10019010')).toContainText('Music may be needed');
  await expect(row('ba-gl-52010')).toContainText('Missing effect');
  await row(soundtrack).click();
  await expect(page.locator('.story-limitations')).toContainText(
    '10000_Title_Sound.ogg',
  );
  await page.goto('/downloads/ba-gl-10019010');
  await expect(page.locator('.story-limitations')).toContainText(
    'Theme_24_Intro.ogg',
  );
});

test('verified copies take precedence over catalog warnings', async ({
  page,
}) => {
  await page.goto(route);
  await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem('onlystory.v1')!);
    data.installed[id] = true;
    data.installations = {
      [id]: { files: [], voices: ['ja', 'zh-CN'], baIntegrity: 'verified' },
    };
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
  }, soundtrack);
  await page.reload();
  const row = page.locator('[data-story-id="' + soundtrack + '"]');
  await expect(row).toContainText('Verified');
  await expect(row.locator('.story-caution')).toHaveCount(0);
});
