import { expect, test } from '@playwright/test';
import { testAudioBank } from './gfl1-audio-bank';
import { episodes } from '../src/fixtures';
import { emptyData, type Episode } from '../src/model';

test('GFL1 installs without a Steam export and can refresh a silent story with playable music', async ({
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
  const bank = testAudioBank();
  let includeMusic = false;
  await page.route('https://gf-cn.cdn.sunborngame.com/qa/theme.dat', (route) =>
    route.fulfill({ body: bank }),
  );
  await page.route(
    'https://raw.githubusercontent.com/gf-data-tools/**',
    (route) => {
      const url = route.request().url();
      if (url.endsWith('/resdata_no_hash.json'))
        return route.fulfill({
          json: {
            resHttpsUrl: 'https://gf-cn.cdn.sunborngame.com/qa/',
            bytesData: [
              {
                fileName: 'Theme.acb',
                resname: 'theme',
                sizeCompress: bank.length,
              },
            ],
          },
        });
      if (url.endsWith('/avgtxt/profiles.txt'))
        return route.fulfill({ body: 'black\n' });
      if (url.endsWith('/avgtxt/example.txt'))
        return route.fulfill({
          body:
            '()||<BIN>0</BIN>' +
            (includeMusic ? '<BGM>Theme</BGM>' : '') +
            '<Speaker>Kalina</Speaker>:Welcome to the test!\n',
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

  // Older web downloads were labelled complete even when the BGM was absent.
  includeMusic = true;
  await page.goto('/games/gfl1/events/gfl1-install-test');
  const row = page.locator('[data-story-id="gfl1-example"]');
  await row.locator('.actions-trigger').click();
  await page.getByRole('menuitem', { name: 'Download again' }).click();
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            JSON.parse(localStorage.getItem('onlystory.v1')!).installations[
              id
            ].files.some((file: string) => file.endsWith('.ogg')),
          story.id,
        ),
      { timeout: 20000 },
    )
    .toBe(true);
  await page.goto('/read/gfl1/gfl1-example');
  const music = page.locator('audio[loop]:not([data-testid])');
  await expect(music).toHaveAttribute('src', /blob:/);
  const enable = page.getByRole('button', { name: 'Enable audio' });
  if (await enable.isVisible()) await enable.click();
  await expect
    .poll(() =>
      music.evaluate((element: HTMLAudioElement) => element.currentTime),
    )
    .toBeGreaterThan(0);
  const peak = await music.evaluate(async (element: HTMLAudioElement) => {
    const decoder = new OfflineAudioContext(1, 1, 44100);
    const audio = await decoder.decodeAudioData(
      await (await fetch(element.src)).arrayBuffer(),
    );
    return audio
      .getChannelData(0)
      .reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  });
  expect(peak).toBeGreaterThan(0.01);
});
