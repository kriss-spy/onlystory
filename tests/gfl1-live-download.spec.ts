import { expect, test } from '@playwright/test';
import { episodes } from '../src/fixtures';
import { emptyData, type Episode } from '../src/model';

test('a GFL1 event installs live files without requesting the original Steam export', async ({
  page,
}) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const contentUrl = '/private/gfl1/chapters/example.json';
  const story: Episode = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1-example',
    game: 'gfl1',
    collectionId: 'gfl1-install-test',
    story: 'Live install test',
    title: 'Briefing',
    origin: 'game',
    nodes: [],
    entryNodeId: 'example:1',
    assets: [
      contentUrl,
      '/private/gfl1/source/example.txt',
      '/private/gfl1/images/old.webp',
    ],
    content: { url: contentUrl, count: 2, format: 'gfl1-story-v1' },
  };
  await page.addInitScript(
    ({ data, story }) => {
      if (!localStorage.getItem('onlystory.v1')) {
        localStorage.setItem('onlystory.v1', JSON.stringify(data));
        localStorage.setItem(
          'onlystory.user-catalog.v1',
          JSON.stringify({ version: 1, episodes: [story] }),
        );
      }
    },
    { data, story },
  );
  const localRequests: string[] = [];
  await page.route('**/private/gfl1/**', (route) => {
    localRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404 });
  });
  await page.route(
    'https://raw.githubusercontent.com/gf-data-tools/**',
    (route) => {
      const url = route.request().url();
      if (url.endsWith('/resdata_no_hash.json'))
        return route.fulfill({ json: {} });
      if (url.endsWith('/avgtxt/profiles.txt'))
        return route.fulfill({ body: 'black\n' });
      if (url.endsWith('/avgtxt/example.txt'))
        return route.fulfill({
          body: '()||<BIN>0</BIN><Speaker>Kalina</Speaker>:Welcome to the test!\n',
        });
      return route.fulfill({ status: 404 });
    },
  );
  await page.goto('/games/gfl1');
  const event = page.locator('.event-row').filter({ hasText: story.story });
  await event.locator('.direct-download').click({ timeout: 7000 });
  await expect(event).toContainText(/Downloaded|Retry/);
  expect(localRequests).toEqual([]);
  await expect(event.locator('.downloaded-mark')).toBeVisible();
  expect(
    await page.evaluate(
      (id) =>
        JSON.parse(localStorage.getItem('onlystory.v1')!).installations[id]
          .files,
      story.id,
    ),
  ).toEqual([contentUrl]);
  await page.goto('/read/gfl1/gfl1-example');
  await expect(
    page.getByText('Welcome to the test!', { exact: true }).first(),
  ).toBeVisible();
});
