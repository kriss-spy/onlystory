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

test('GFL1 scan follows the cropped screen through resize, wrap and reduced motion', async ({
  page,
}) => {
  await page.setContent(`<div class="gfl1-transmission-screen">
    <span class="gfl1-transmission-scan"></span></div>`);
  await page.addStyleTag({ path: 'src/styles.css' });
  const scan = page.locator('.gfl1-transmission-scan');
  const position = (time?: number) =>
    scan.evaluate((line, time) => {
      if (time !== undefined) {
        const animation = line.getAnimations()[0];
        animation.pause();
        animation.currentTime = time;
      }
      const screen = line.parentElement!.getBoundingClientRect();
      return (line.getBoundingClientRect().top - screen.top) / screen.height;
    }, time);

  await expect(scan).toHaveCSS('height', '2px');
  expect(await position(0)).toBeCloseTo(-0.02, 3);
  expect(await position(1000)).toBeCloseTo(0.24, 3);
  const layoutTop = await scan.evaluate((line) => getComputedStyle(line).top);
  expect(await position(3000)).toBeCloseTo(0.76, 3);
  await expect(scan).toHaveCSS('top', layoutTop);
  await page.setViewportSize({ width: 1921, height: 1080 });
  expect(await position()).toBeCloseTo(0.76, 3);
  await expect(scan).toHaveCSS('transform', 'none');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await position()).toBeCloseTo(0.76, 3);
  await expect(scan).not.toHaveCSS('transform', 'none');
  expect(await position(4000)).toBeCloseTo(-0.02, 3);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(scan).toHaveCSS('animation-name', 'none');
  expect(await position()).toBeCloseTo(0.32, 3);
});
