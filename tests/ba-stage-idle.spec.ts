import { expect, test } from '@playwright/test';
import { initialBaState } from '../src/playback/ba/state';
import type { BaAssets } from '../src/playback/ba/types';

const assets: BaAssets = {
  version: 1,
  gameVersion: 'test',
  backgrounds: {
    1: {
      name: 'still',
      url:
        'data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>',
        ),
    },
  },
  transitions: {
    1: {
      TransitionIn: 'fade',
      TransitionOut: 'fade',
      TransitionInDuration: 100,
      TransitionOutDuration: 100,
    },
  },
  characters: {},
  music: {},
  sounds: {},
  voices: {},
  emotions: {},
  effects: {},
  files: [],
};

test.beforeEach(async ({ page }) => {
  await page.route('**/stage-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div style="width:320px;height:180px"></div>',
    }),
  );
  await page.goto('/stage-test');
});

for (const observer of [true, false]) {
  test(`a still stage wakes and settles after transitions, resize and visibility changes (ResizeObserver ${observer})`, async ({
    page,
  }) => {
    const result = await page.evaluate(
      async ({ assets, state, observer }) => {
        if (!observer) Reflect.deleteProperty(window, 'ResizeObserver');
        const module = '/src/playback/ba/stage.ts';
        const { BaStage } = await import(module);
        const host = document.querySelector('div')!;
        const stage = new BaStage(host, assets);
        await stage.prepare();
        const canvas = host.querySelector<HTMLCanvasElement>('.ba-signal')!;
        const context = canvas.getContext('2d')!;
        let clears = 0;
        const clear = context.clearRect.bind(context);
        context.clearRect = (...args) => {
          clears++;
          clear(...args);
        };
        const frames = async () => {
          for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
          const count = clears;
          clears = 0;
          return count;
        };
        stage.show(state, true);
        await frames();
        const idle = await frames();

        const row = { Transition: 1, ScriptKr: '#zmc;move;100,100;1500;100' };
        const overlay = host.querySelector('.ba-transition')!;
        const background = host.querySelector('.ba-background')!;
        stage.fadeOut(row, false);
        await Promise.all(overlay.getAnimations().map((a) => a.finished));
        const fade = getComputedStyle(overlay).opacity;
        stage.show({ ...state, zoom: { size: 1500, x: 100, y: 100 } });
        stage.moveCamera(row, false);
        stage.transition(row, false);
        const animations = host.getAnimations({ subtree: true });
        await Promise.all(animations.map((a) => a.finished));
        const transition = getComputedStyle(overlay).opacity;
        const scale = new DOMMatrix(getComputedStyle(background).transform).a;
        const redraws = await frames();

        host.style.width = '400px';
        if (!observer) window.dispatchEvent(new Event('resize'));
        const resized = await frames();
        const width = canvas.width;
        const captionX =
          host.querySelector<HTMLElement>('.ba-screen-text')!.style.left;
        document.dispatchEvent(new Event('visibilitychange'));
        const restored = await frames();

        stage.show(state);
        stage.dispose();
        window.dispatchEvent(new Event('resize'));
        document.dispatchEvent(new Event('visibilitychange'));
        return {
          idle,
          fade,
          animations: animations.length,
          transition,
          scale,
          redraws,
          resized,
          width,
          captionX,
          restored,
          disposed: await frames(),
        };
      },
      {
        assets,
        state: {
          ...initialBaState(),
          background: 1,
          captions: [
            { row: 1, text: 'Still', x: 0, y: 0, size: 48, color: '#fff' },
          ],
        },
        observer,
      },
    );
    expect(result).toEqual({
      idle: 0,
      fade: '1',
      animations: 2,
      transition: '0',
      scale: 2,
      redraws: 1,
      resized: 1,
      width: 400,
      captionX: '200px',
      restored: 1,
      disposed: 0,
    });
  });
}

test('a late image decode cannot restart a disposed stage or affect its replacement', async ({
  page,
}) => {
  const result = await page.evaluate(
    async ({ assets, state }) => {
      const module = '/src/playback/ba/stage.ts';
      const { BaStage } = await import(module);
      const host = document.querySelector('div')!;
      const stage = new BaStage(host, assets);
      const decode = HTMLImageElement.prototype.decode;
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        started.resolve();
        await finish.promise;
      };
      const ready = stage.prepare();
      await started.promise;
      stage.dispose();
      host.textContent = 'next scene';
      host.dataset.characters = 'next';
      finish.resolve();
      await ready;
      stage.show(state, true);
      stage.dispose();
      await new Promise(requestAnimationFrame);
      return {
        host: host.textContent,
        characters: host.dataset.characters,
        frames: stage.diagnostics.frames,
      };
    },
    { assets, state: { ...initialBaState(), background: 1 } },
  );
  expect(result).toEqual({ host: 'next scene', characters: 'next', frames: 0 });
});
