import { test, expect } from '@playwright/test';
import { staticHost } from '../helpers/static-host';
import { episodes } from '../../src/fixtures';
import { emptyData, type Episode } from '../../src/model';

test('a static install offers live GFL1 downloads and gates GFL2 without fetching missing files', async ({
  page,
}) => {
  const host = await staticHost();
  // Supply catalog metadata only. The optional private library is absent in CI.
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const stories = (['gfl1', 'gfl2'] as const).map((game): Episode => ({
    ...episodes.find((e) => e.game === game)!,
    id: game + '-static-story',
    origin: 'game',
    nodes: [],
    assets: [],
    content: {
      url: `/private/${game}/story.json`,
      count: 1,
      format: game === 'gfl1' ? 'gfl1-story-v1' : 'gfl2-text-v1',
    },
  }));
  await page.addInitScript(
    ({ data, stories }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({ version: 1, episodes: stories }),
      );
    },
    { data, stories },
  );
  try {
    await page.goto(host.origin + '/games');
    await expect(
      page.locator('.game-card').filter({ hasText: "Girls' Frontline 2" }),
    ).toContainText('DOWNLOADER PENDING');
    await expect(
      page.locator('.game-card[href="/games/gfl1"]'),
    ).not.toContainText('DOWNLOADER PENDING');
    for (const { game, id, title } of stories) {
      const available = game === 'gfl1';
      await page.goto(host.origin + '/manage?game=' + game);
      await page.getByLabel('Search downloads').fill(title);
      const row = page.locator('.download-item').filter({
        has: page.getByRole('link', { name: title, exact: true }),
      });
      await expect(row).toContainText(
        available ? 'Available to download' : 'Downloader not available yet',
      );
      await expect(row.getByRole('button')).toBeEnabled({ enabled: available });
      await expect(row.getByRole('checkbox')).toBeEnabled({
        enabled: available,
      });
      await expect(
        page.getByRole('checkbox', { name: 'Select all visible episodes' }),
      ).toBeEnabled({ enabled: available });
      await page.goto(host.origin + `/read/${game}/${id}`);
      await expect(
        page.getByRole('heading', {
          name: available ? title : 'Downloader pending',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Retry chapter' }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Download & Read', exact: true }),
      ).toHaveCount(available ? 1 : 0);
    }
    expect(
      host.privateRequests.filter((url) => /^\/private\/gfl[12][/-]/.test(url)),
    ).toEqual([]);
  } finally {
    await host.close();
  }
});
