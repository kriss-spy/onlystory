import { expect, test } from '@playwright/test';
import { initialBaState } from '../src/playback/ba/state';

test('leaving a Spine background captures only when the overlay can keep the image', async ({
  page,
}) => {
  await page.route('**/transition-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div style="width:320px;height:180px"></div>',
    }),
  );
  await page.goto('/transition-test');
  const result = await page.evaluate(async (state) => {
    const stageModule = '/src/playback/ba/stage.ts';
    const backgroundModule = '/src/playback/ba/background-spine.ts';
    const { BaStage } = await import(stageModule);
    const { BaSpineBackground } = await import(backgroundModule);
    const host = document.querySelector('div')!;
    const fade = { TransitionIn: 'fade', TransitionInDuration: 200 };
    const stage = new BaStage(host, {
      backgrounds: { 1: { renderer: 'spine' }, 2: { renderer: 'spine' } },
      characters: {},
      transitions: {
        1: fade,
        2: { ...fade, TransitionIn: 'fade_white' },
        3: { TransitionIn: 'bgoverlap', TransitionOutDuration: 300 },
      },
    });
    // Supply a real outgoing WebGL frame without the private game library.
    const spine = new BaSpineBackground(
      stage.background,
      stage.requests.signal,
    );
    stage.spineBackground = spine;
    spine.models.set(1, {});
    spine.models.set(2, {});
    const gl = spine.context.gl;
    gl.clearColor(0.25, 0.5, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const image = `url("${spine.canvas.toDataURL()}")`;
    let captures = 0;
    const capture = spine.capture.bind(spine);
    spine.capture = () => {
      captures++;
      return capture();
    };
    const overlay = host.querySelector<HTMLElement>('.ba-transition')!;
    function play(transition?: number, instant = false, background = 0) {
      stage.finish();
      spine.show(1);
      captures = 0;
      const row =
        transition === undefined ? undefined : { Transition: transition };
      stage.show({ ...state, background }, instant, row);
      const duration = row ? stage.transition(row, instant) : 0;
      const style = getComputedStyle(overlay);
      return {
        captures,
        duration,
        previous: style.backgroundImage === image,
        color: style.backgroundColor,
      };
    }
    const black = play(1);
    const white = play(2, false, 2);
    const overlap = play(3);
    const unchanged = play(3, false, 1);
    const fallback = [play(undefined, true), play(0), play(99), play(1, true)];
    stage.configure(true);
    fallback.push(play(2));
    stage.configure(false);
    const replay = play(1);
    stage.finish();
    const pending = overlay.getAnimations().length;
    spine.models.clear();
    stage.dispose();
    return { black, white, overlap, unchanged, fallback, replay, pending };
  }, initialBaState());
  expect(result.black).toEqual({
    captures: 0,
    duration: 200,
    previous: false,
    color: 'rgb(0, 0, 0)',
  });
  expect(result.white).toEqual({
    ...result.black,
    color: 'rgb(255, 255, 255)',
  });
  expect(result.overlap).toEqual({
    captures: 1,
    duration: 300,
    previous: true,
    color: 'rgba(0, 0, 0, 0)',
  });
  expect(result.unchanged.captures).toBe(0);
  for (const fallback of result.fallback)
    expect(fallback).toMatchObject({
      captures: 1,
      duration: 0,
      previous: true,
    });
  expect(result.replay).toEqual(result.black);
  expect(result.pending).toBe(0);
});
