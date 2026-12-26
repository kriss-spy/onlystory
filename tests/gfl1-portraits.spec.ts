import { expect, test } from '@playwright/test';
import { episodes } from '../src/fixtures';
import { emptyData } from '../src/model';

test('GFL1 loads transmission sprites once per call and releases them on return', async ({
  page,
}) => {
  const example = episodes.find((episode) => episode.game === 'gfl1')!;
  const communication = {
    frameUrl: '/frame.svg',
    markerUrl: '/marker.svg',
  };
  const actor = {
    name: 'Mira',
    expression: 0,
    active: true,
    url: '/actor.svg',
  };
  const frame = (communication: boolean) => ({
    background: { name: 'white', color: '#fff' },
    actors: [{ ...actor, communication }],
  });
  const frames = {
    ordinary: frame(false),
    call: frame(true),
    reply: frame(true),
  };
  const ids = Object.keys(frames);
  const episode = {
    ...example,
    id: 'gfl1-portraits',
    nodes: ids.map((id, i) => ({
      ...example.nodes[0],
      bgm: undefined,
      id,
      next: ids[i + 1],
    })),
    renderer: { id: 'gfl1', payload: { frames, communication } },
  };
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  // Seed an isolated reader with cached art and the same actor key on every passage.
  await page.goto('/manifest.webmanifest');
  await page.evaluate(
    async ({ data, episode, paths }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({ version: 1, episodes: [episode] }),
      );
      const cache = await caches.open('onlystory.media.v1');
      for (const path of paths)
        await cache.put(path, await fetch('/demo/platform.svg'));
    },
    { data, episode, paths: [actor.url, ...Object.values(communication)] },
  );
  await page.addInitScript((paths) => {
    const match = Cache.prototype.match;
    Cache.prototype.match = function (request, options) {
      if (paths.includes(String(request))) performance.mark('sprite-read');
      return match.call(this, request, options);
    };
  }, Object.values(communication));
  const reads = () =>
    page.evaluate(() => performance.getEntriesByName('sprite-read').length);
  await page.goto('/read/gfl1/gfl1-portraits');
  const position = page.getByRole('slider', {
    name: 'Story position',
    exact: true,
  });
  const ordinary = page.locator('.gfl1-character');
  await expect(ordinary).toHaveAttribute('src', /^blob:/);
  expect(await reads()).toBe(0);

  await position.fill('1');
  const call = page.getByRole('img', { name: 'Transmission from Mira' });
  const border = call.locator('.gfl1-transmission-border');
  const marker = call.locator('.gfl1-transmission-marker');
  await expect(border).toHaveCSS('border-image-source', /blob:/);
  await expect(marker).toHaveCSS('background-image', /blob:/);
  const urls = await Promise.all(
    [border, marker].map((sprite) =>
      sprite.evaluate(
        (el) => el.getAttribute('style')!.match(/blob:[^"]+/)![0],
      ),
    ),
  );
  await position.fill('2');
  await expect(call).toBeVisible();
  await position.fill('0');
  await expect(ordinary).toHaveAttribute('src', /^blob:/);
  expect(await reads()).toBe(2);
  const released = await page.evaluate(async (urls) => {
    const results = await Promise.allSettled(urls.map((url) => fetch(url)));
    return results.map((result) => result.status);
  }, urls);
  expect(released).toEqual(['rejected', 'rejected']);
});
