import { expect, test } from '@playwright/test';
import { initialBaState } from '../src/playback/ba/state';

test('smoke carries across the choice and gunfire follows each authored wait', async ({
  page,
}) => {
  await page.route('**/effect-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div style="width:640px;height:360px;position:relative;overflow:hidden;background:black"></div>',
    }),
  );
  await page.goto('/effect-test');
  const result = await page.evaluate(async (state) => {
    const module = '/src/playback/ba/overlays.ts';
    const { BaOverlays } = await import(module);
    const host = document.querySelector('div')!;
    const stage = new BaOverlays(
      host,
      { effects: {}, emotions: {} },
      new AbortController().signal,
    );
    const show = (effect: number, instant = false, reduced = false) =>
      stage.show({ ...state, effect }, instant, reduced, 0);
    const animations = () => host.getAnimations({ subtree: true });
    show(1851682098);
    const first = animations()[0];
    show(1851682098);
    const smoke =
      first.effect!.getTiming().iterations === Infinity &&
      first === animations()[0];
    show(0);
    const cleared =
      animations().length === 0 &&
      !host.querySelector('.ba-main-atmosphere-layer');
    const shots = [2461497518, 1621451241, 2298143578].map((id) => {
      show(id);
      const flashes = animations();
      const end = Math.max(
        ...flashes.map((a) => Number(a.effect!.getComputedTiming().endTime)),
      );
      const shot = flashes[0];
      shot.pause();
      shot.currentTime = 45;
      const target = (shot.effect as KeyframeEffect).target!;
      const visible = Number(getComputedStyle(target).opacity) > 0;
      stage.finish();
      const finished =
        flashes.every((a) => a.playState === 'finished') &&
        getComputedStyle(target).opacity === '0';
      show(0);
      show(id, true);
      const skipped = !animations().length;
      show(0);
      show(id, false, true);
      const reduced = !animations().length;
      show(0);
      return { end, visible, finished, skipped, reduced };
    });
    stage.dispose();
    return { smoke, cleared, shots };
  }, initialBaState());
  expect(result).toEqual({
    smoke: true,
    cleared: true,
    shots: [500, 1000, 1500].map((end) => ({
      end,
      visible: true,
      finished: true,
      skipped: true,
      reduced: true,
    })),
  });
});
