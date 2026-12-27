import { expect, test, type Page } from '@playwright/test';
import { HISTORY_KEY } from '../src/download-status';
import { episodes } from '../src/fixtures';
import { emptyData } from '../src/model';

async function openQueue(page: Page, ids: string[]) {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  data.preferences.games = { pjsk: { catalogLocale: 'en' } };
  await page.addInitScript(
    ({ data, ids, key }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        key,
        JSON.stringify(
          ids.map((episodeId, i) => ({
            episodeId,
            status: 'failed',
            bytes: 0,
            total: 10,
            finishedAt: ids.length - i,
          })),
        ),
      );
    },
    { data, ids, key: HISTORY_KEY },
  );
  await page.goto('/downloads');
  await expect(page.locator('.download-queue li')).toHaveCount(ids.length);
}

test('history follows the latest matching attempt, translated titles and missing episodes offline', async ({
  page,
  context,
}) => {
  await openQueue(page, [
    'gfl2-2',
    'gfl1-1',
    'gfl2-1',
    'pjsk-cn-event-1000001',
    'pjsk-cn-event-1000002',
    'lost-1',
    'lost-2',
    'lost-3',
    'lost-4',
  ]);
  await context.setOffline(true);
  const search = page.getByRole('searchbox');
  const groups = page.locator('.download-queue summary span');
  await expect(groups.first()).toHaveText('GFL2 · Night platform');
  await search.fill('girls’ train');
  await expect(groups).toHaveText([
    'GFL1 · Night platform',
    'GFL2 · Night platform',
  ]);
  await page.locator('summary').first().click();
  await page.evaluate((key) => {
    const job = {
      episodeId: 'gfl2-1',
      status: 'failed',
      error: 'Stopped early',
      finishedAt: 20,
      bytes: 1,
      total: 10,
    };
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: key + ':' + job.episodeId,
        newValue: JSON.stringify([job]),
      }),
    );
  }, HISTORY_KEY);
  await expect(groups).toHaveText([
    'GFL2 · Night platform',
    'GFL1 · Night platform',
  ]);
  await expect(page.getByText('Stopped early')).toBeVisible();
  await expect(page.locator('details').last()).toHaveJSProperty('open', false);
  await search.fill('PROJECT ひとりぼっち');
  await expect(page.locator('.download-queue strong')).toHaveText(
    'Alone in the Rain',
  );
  await search.fill('no such episode');
  await expect(page.getByText('No matching episodes')).toBeVisible();
  await search.fill('lost 2');
  await expect(groups).toHaveText('Other stories');
  await expect(page.locator('.download-queue strong')).toHaveText('lost-2');
  await expect(page.locator('.download-queue button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page.getByLabel('App language', { exact: true }).selectOption('ja');
  await page.keyboard.press('Escape');
  await expect(groups).toHaveText('その他のストーリー');
});

test('retry drops the history row while active and restores actions on cancel and completion', async ({
  page,
}) => {
  await openQueue(page, [
    'gfl2-1',
    ...Array.from({ length: 8 }, (_, i) => 'lost-' + i),
  ]);
  const search = page.getByRole('searchbox');
  await search.fill('train');
  await page.route('**/demo/voice.wav', () => {});
  const request = page.waitForRequest('**/demo/voice.wav');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await retry.click();
  await request;
  await expect(page.getByText('No matching episodes')).toBeVisible();
  await expect(page.locator('.download-queue li')).toHaveCount(1);
  await page
    .getByRole('button', { name: 'Cancel download', exact: true })
    .click();
  await expect(page.locator('.download-queue-status')).toContainText(
    'Canceled',
  );
  await expect(search).toHaveValue('train');
  await page.unroute('**/demo/voice.wav');
  await retry.click();
  await expect(page.getByRole('link', { name: 'Read story' })).toHaveAttribute(
    'href',
    '/read/gfl2/gfl2-1?line=arrival',
  );
  await expect(page.locator('.download-queue li')).toHaveCount(1);
});

test('history enables retry when the local library becomes available', async ({
  page,
}) => {
  const episode = { ...episodes[0], id: 'local-only', origin: 'game' };
  await page.addInitScript((episode) => {
    localStorage.setItem(
      'onlystory.user-catalog.v1',
      JSON.stringify({ version: 1, episodes: [episode] }),
    );
  }, episode);
  const library = Promise.withResolvers<void>();
  await page.route('**/onlystory-local-library.json', async (route) => {
    await library.promise;
    await route.fulfill({ json: { version: 1, localLibrary: true } });
  });
  await openQueue(page, [episode.id]);
  const row = page.locator('.download-queue li');
  await expect(row.locator('strong')).toHaveText(episode.title);
  await expect(row.getByRole('button')).toHaveCount(0);
  library.resolve();
  await expect(row.getByRole('button', { name: 'Retry' })).toBeVisible();
});
