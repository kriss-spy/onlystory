import { expect, test } from '@playwright/test';
import { initialBaState } from '../src/playback/ba/state';

test('moving emotions follow the face during entry without repeated layouts', async ({
  page,
}) => {
  await page.route('**/emotion-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<link rel="stylesheet" href="/src/styles.css"><div style="position:relative;width:800px;height:400px"></div>',
    }),
  );
  await page.goto('/emotion-test');
  const track = await page.evaluateHandle(async (state) => {
    const module = '/src/playback/ba/overlays.ts';
    const { BaOverlays } = await import(module);
    const host = document.querySelector('div')!;
    const icon =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="40"/>',
      );
    const overlays = new BaOverlays(
      host,
      { emotions: { Emoji_Exclamation: icon, Emoji_Question: icon } },
      new AbortController().signal,
    );
    const actors = {
      a: { name: 'a', visible: true, position: 2, emotion: '!' },
      b: { name: 'b', visible: true, position: 4, emotion: '?!' },
    };
    overlays.show({ ...state, actors }, false, false, 45);
    const icons = [...host.querySelectorAll('.ba-emotion')];
    for (const animation of host.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = 150;
    }
    const move = (offset: number) => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      for (const [name, x] of [
        ['a', 300],
        ['b', 500],
      ] as const) {
        const left = x + offset;
        const top = 120 + offset;
        overlays.positionEmotion(
          name,
          { left, right: left + 60, top, bottom: top + 60 },
          width,
          height,
        );
      }
      return icons.map((icon) => {
        const { x, y, width, height } = icon.getBoundingClientRect();
        return [x + width / 2, y + height / 2, width, height].map(Math.round);
      });
    };
    move(0);
    await Promise.all([...host.querySelectorAll('img')].map((i) => i.decode()));
    move(0);
    return move;
  }, initialBaState());

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const layouts = async () =>
    (await cdp.send('Performance.getMetrics')).metrics.find(
      (m) => m.name === 'LayoutCount',
    )!.value;
  const start = await layouts();
  const moving = await track.evaluate((move) => {
    for (let i = 1; i < 20; i++) move(i);
    return move(20);
  });
  expect((await layouts()) - start).toBe(0);
  // 150 ms into the pop-in, both sprites should be scaled to 110%.
  expect(moving).toEqual([
    [304, 120, 22, 44],
    [489, 120, 55, 44],
  ]);
  expect(
    await track.evaluate((move) => {
      document.querySelector('div')!.style.height = '320px';
      return move(0);
    }),
  ).toEqual([
    [287, 104, 18, 35],
    [475, 104, 44, 35],
  ]);
});
