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

test('frozen actor and signal pixels remain visible between draws', async ({
  page,
}) => {
  const probe = await page.evaluateHandle(
    async ({ assets, state }) => {
      const module = '/src/playback/ba/stage.ts';
      const { BaStage } = await import(module);
      const spineModule =
        '/node_modules/@esotericsoftware/spine-webgl/dist/index.js';
      const spine = await import(spineModule);
      const host = document.querySelector('div')!;
      host.style.position = 'relative';
      const stage = new BaStage(host, assets);
      await stage.prepare();
      for (const canvas of host.querySelectorAll('canvas')) {
        canvas.style.cssText = 'position:absolute;inset:0';
      }

      // Render a single textured region without a private skeleton or atlas.
      const atlas = new spine.TextureAtlas(
        'red.png\nsize: 8, 8\nfilter: Linear, Linear\nred\nbounds: 0, 0, 8, 8\n',
      );
      const texture = document.createElement('canvas');
      texture.width = texture.height = 8;
      const ctx = texture.getContext('2d')!;
      ctx.fillStyle = 'red';
      ctx.fillRect(0, 0, 8, 8);
      atlas.pages[0].setTexture(new spine.GLTexture(stage.context, texture));
      const data = new spine.SkeletonJson(
        new spine.AtlasAttachmentLoader(atlas),
      ).readSkeletonData({
        skeleton: { width: 540, height: 1080 },
        bones: [{ name: 'root' }],
        slots: [{ name: 'body', bone: 'root', attachment: 'red' }],
        skins: [
          {
            name: 'default',
            attachments: {
              body: { red: { width: 500, height: 1080, y: 540 } },
            },
          },
        ],
      });
      const skeleton = new spine.Skeleton(data);
      const animation = new spine.AnimationState(
        new spine.AnimationStateData(data),
      );
      stage.models.set('demo', {
        skeleton,
        animation,
        atlas,
        face: '',
        blink: 5,
      });
      stage.assets.characters.demo = { model: 'demo' };
      const actor = {
        name: 'demo',
        face: '',
        visible: true,
        position: 3,
        action: '',
      };
      let draws = 0;
      const draw = stage.renderer.drawSkeleton.bind(stage.renderer);
      stage.renderer.drawSkeleton = (...args: unknown[]) => {
        draws++;
        draw(...args);
      };
      const settle = async () => {
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        return draws;
      };
      stage.configure(true);
      stage.show(state, true);
      await settle();
      return {
        stage,
        settle,
        show(signal: boolean) {
          stage.show(
            { ...state, actors: { demo: { ...actor, signal } } },
            true,
          );
        },
      };
    },
    { assets, state: initialBaState() },
  );

  // Compare the composited canvas. WebGL may discard the drawing buffer
  // after presenting it, so a later readPixels() can return transparent black.
  const screenshot = () => page.locator('body > div').screenshot();
  const empty = await screenshot();
  let previous = empty;
  for (const signal of [false, true]) {
    const count = await probe.evaluate(({ show, settle }, signal) => {
      show(signal);
      return settle();
    }, signal);
    expect(count).toBe(signal ? 2 : 1);
    const shown = await screenshot();
    expect(shown.equals(empty)).toBe(false);
    if (signal) expect(shown.equals(previous)).toBe(false);
    previous = shown;
    expect(await probe.evaluate(({ settle }) => settle())).toBe(count);
    expect((await screenshot()).equals(shown)).toBe(true);
  }
  const moving = await probe.evaluate(({ stage, settle }) => {
    stage.configure(false);
    return settle();
  });
  expect(moving).toBeGreaterThan(3);
  const frozen = await probe.evaluate(({ stage, settle }) => {
    stage.configure(true);
    return settle();
  });
  expect(
    await probe.evaluate(({ stage, settle }) => {
      stage.configure(true, 90);
      return settle();
    }),
  ).toBe(frozen);
  await probe.evaluate(({ stage }) => stage.dispose());
});
