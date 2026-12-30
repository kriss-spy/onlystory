import { expect, test } from '@playwright/test';
import { initialBaState } from '../src/playback/ba/state';

test('only an animated overlap retains the outgoing Spine frame', async ({
  page,
}) => {
  await page.route('**/transition-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<style>.ba-transition { width:100%; height:100% }</style>
        <div style="width:320px;height:180px"></div>`,
    }),
  );
  await page.goto('/transition-test');
  const result = await page.evaluate(async (state) => {
    const stageModule = '/src/playback/ba/stage.ts';
    const backgroundModule = '/src/playback/ba/background-spine.ts';
    const { BaStage } = await import(stageModule);
    const { BaSpineBackground } = await import(backgroundModule);
    const host = document.querySelector('div')!;
    const fade = {
      TransitionIn: 'fade',
      TransitionOut: 'fade',
      TransitionInDuration: 200,
    };
    const stage = new BaStage(host, {
      backgrounds: { 1: { renderer: 'spine' }, 2: { renderer: 'spine' } },
      characters: {},
      transitions: {
        1: fade,
        2: { ...fade, TransitionIn: 'fade_white' },
        3: {
          TransitionIn: 'bgoverlap',
          TransitionOut: 'bgoverlap',
          TransitionOutDuration: 300,
        },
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
    spine.canvas.width = 320;
    spine.canvas.height = 180;
    const gl = spine.context.gl;
    gl.clearColor(0.25, 0.5, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    let captures = 0;
    const capture = spine.capture.bind(spine);
    spine.capture = () => {
      captures++;
      return capture();
    };
    let encodes = 0;
    const encode = spine.canvas.toDataURL.bind(spine.canvas);
    spine.canvas.toDataURL = () => {
      encodes++;
      return encode();
    };
    const overlay = host.querySelector<HTMLElement>('.ba-transition')!;
    function play(transition?: number, instant = false, background = 0) {
      spine.show(1);
      captures = 0;
      const row =
        transition === undefined ? undefined : { Transition: transition };
      if (row && !instant) stage.fadeOut(row, instant);
      stage.show({ ...state, background }, instant, row);
      const duration = row ? stage.transition(row, instant) : 0;
      return {
        captures,
        duration,
        previous: !!overlay.firstElementChild,
        color: getComputedStyle(overlay).backgroundColor,
      };
    }
    const black = play(1);
    const white = play(2, false, 2);
    const unchanged = play(3, false, 1);
    stage.finish();
    const skipped = [play(undefined, true), play(0), play(99), play(3, true)];
    stage.configure(true);
    skipped.push(play(3));
    stage.configure(false);

    const overlap = play(3, false, 2);
    const first = overlay.querySelector('canvas')!;
    // A new overlap starts before the previous cancellation is delivered.
    play(3);
    const frame = overlay.querySelector('canvas')!;
    const animation = overlay.getAnimations()[0];
    animation.pause();
    await animation.ready;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    host.style.width = '200px';
    const style = getComputedStyle(frame);
    const frozen = {
      released: first.width === 0 && !first.isConnected,
      pixel: Array.from(frame.getContext('2d')!.getImageData(0, 0, 1, 1).data),
      size: [frame.width, frame.height, frame.clientWidth, frame.clientHeight],
      fit: style.objectFit,
      position: style.objectPosition,
    };
    animation.finish();
    await animation.finished;
    const released = frame.width === 0 && !overlay.firstElementChild;
    play(3);
    stage.finish();
    const cleared =
      !overlay.firstElementChild && !overlay.getAnimations().length;
    const replay = play(1);
    const fastPathEncodes = encodes;

    // Keep an image fallback when a 2D context cannot be allocated.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = () => null;
    try {
      play(3);
    } finally {
      HTMLCanvasElement.prototype.getContext = getContext;
    }
    const image = overlay.querySelector('img')!;
    await image.decode();
    const fallback = [image.naturalWidth, image.naturalHeight, encodes];
    spine.models.clear();
    stage.dispose();
    return {
      black,
      white,
      overlap,
      unchanged,
      skipped,
      replay,
      frozen,
      released,
      cleared,
      fastPathEncodes,
      fallback,
      disposed: !overlay.firstElementChild,
    };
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
  for (const skipped of result.skipped)
    expect(skipped).toMatchObject({
      captures: 0,
      duration: 0,
      previous: false,
    });
  expect(result.replay).toEqual(result.black);
  expect(result.fastPathEncodes).toBe(0);
  expect(result.frozen).toEqual({
    released: true,
    pixel: [64, 128, 255, 255],
    size: [320, 180, 200, 180],
    fit: 'cover',
    position: '50% 50%',
  });
  expect(result.released).toBe(true);
  expect(result.cleared).toBe(true);
  expect(result.fallback).toEqual([320, 180, 1]);
  expect(result.disposed).toBe(true);
});
