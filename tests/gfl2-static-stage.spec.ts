import { expect, test, type Page } from '@playwright/test';

const overlayImage = (fill: string) => ({
  contentType: 'image/svg+xml',
  body: `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="${fill}"/></svg>`,
});

async function setup(page: Page) {
  await page.goto('/library');
  return page.evaluateHandle(async () => {
    const module = '/src/playback/gfl2/event-stage.ts';
    const { EventStage } = await import(module);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;width:160px;height:90px';
    document.body.append(host);
    const errors: string[] = [];
    const stage = new EventStage(
      host,
      {
        backgrounds: {
          room: { color: '#ff0000' },
          overlay: { url: '/overlay.svg' },
          replacement: { url: '/replacement.svg' },
        },
        characters: { narrator: { kind: 'sound-only' } },
        layers: {},
      },
      (message: string) => errors.push(message),
    );
    const room = {
      id: 'room',
      kind: 'background',
      layer: 'BgDefault',
      pattern: [],
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      color: '#ffffff',
      alpha: 1,
      darkness: 0,
      order: 1,
      sourceRow: 1,
      delay: 0,
      fade: 0,
    };
    const overlay = { ...room, id: 'overlay', kind: 'sprite', order: 2 };
    const { ticker, renderer } = stage.app;
    const { interaction } = renderer.plugins;
    const gl: WebGLRenderingContext = renderer.gl;
    const pixel = new Uint8Array(4);
    let renders = 0;
    // Sample the presented frame. Calling render() here would mask missing updates.
    renderer.on('postrender', () => {
      renders++;
      gl.readPixels(
        gl.drawingBufferWidth / 2,
        gl.drawingBufferHeight / 2,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixel,
      );
    });
    const sample = () => ({
      renders,
      running: ticker.started,
      polling: interaction.useSystemTicker,
      rgb: [...pixel.slice(0, 3)],
      width: gl.drawingBufferWidth,
      errors,
    });
    const frames = async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return sample();
    };
    stage.show({ layers: [room] }, true);
    return { stage, host, gl, room, overlay, sample, frames };
  });
}

test.describe('GFL2 canvas at fractional density', () => {
  test.use({ deviceScaleFactor: 1.25 });

  test('moving filtered edges match a multisampled canvas', async ({
    page,
  }) => {
    const probe = await setup(page);
    const result = await probe.evaluate(({ stage, room, gl, host }) => {
      const renderer = stage.app.renderer;
      const reference = new renderer.constructor({
        width: host.clientWidth,
        height: host.clientHeight,
        resolution: renderer.resolution,
        antialias: true,
      });
      const pixels = (target: typeof renderer) => {
        target.render(stage.app.stage);
        const context: WebGLRenderingContext = target.gl;
        const { drawingBufferWidth: w, drawingBufferHeight: h } = context;
        const data = new Uint8Array(w * h * 4);
        context.readPixels(
          0,
          0,
          w,
          h,
          context.RGBA,
          context.UNSIGNED_BYTE,
          data,
        );
        return data;
      };
      try {
        const layer = {
          ...room,
          x: 501.25,
          rotation: 17,
          darkness: 0.5,
          maskHeight: 0.2,
          tween: { type: 'MoveTo', args: { time: 1 }, loop: 1, sourceRow: 2 },
        };
        stage.show({ layers: [layer] }, false);
        stage.app.stop();
        const view = stage.views.get(room.id);
        const frames = [120, 510, 870].map((elapsed) => {
          view.motion.start = performance.now() - elapsed;
          stage.tick();
          const actual = pixels(renderer);
          const expected = pixels(reference);
          return {
            matches: actual.every((value, i) => value === expected[i]),
            red: actual.filter((value, i) => i % 4 === 0 && value > 0).length,
          };
        });
        return {
          samples: gl.getParameter(gl.SAMPLES),
          referenceSamples: reference.gl.getParameter(gl.SAMPLES),
          frames,
        };
      } finally {
        reference.destroy(true);
        stage.dispose();
      }
    });
    expect(result.samples).toBe(0);
    test.skip(!result.referenceSamples, 'WebGL did not provide MSAA');
    expect(result.frames.every((frame) => frame.matches)).toBe(true);
    const [start, middle, end] = result.frames.map((frame) => frame.red);
    expect(start).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(end);
    expect(end).toBeGreaterThan(0);
  });
});

test('static graphics sleep between shows, including after delayed fades and motion', async ({
  page,
}) => {
  const probe = await setup(page);
  const red = [255, 0, 0],
    green = [0, 255, 0];
  const idle = async (rgb: number[]) => {
    await expect
      .poll(() => probe.evaluate((p) => p.sample()))
      .toMatchObject({
        running: false,
        polling: false,
        rgb,
        errors: [],
      });
    const before = await probe.evaluate((p) => p.sample());
    expect(await probe.evaluate((p) => p.frames())).toEqual(before);
  };
  await idle(red);

  const ready = Promise.withResolvers<void>();
  await page.route('**/overlay.svg', async (route) => {
    await ready.promise;
    await route.fulfill(overlayImage('lime'));
  });
  await probe.evaluate(({ stage, room, overlay }) =>
    stage.show(
      { layers: [room, { ...overlay, delay: 0.1, fade: 0.1 }] },
      false,
    ),
  );
  await idle(red);
  expect(await probe.evaluate((p) => p.stage.diagnostics.pending)).toEqual([
    'overlay',
  ]);
  ready.resolve();
  await idle(green);

  await probe.evaluate(({ stage, room, overlay }) =>
    stage.show(
      {
        layers: [
          room,
          {
            ...overlay,
            x: 1000,
            tween: {
              type: 'MoveTo',
              args: { delay: 0.1, time: 0.1 },
              loop: 1,
              sourceRow: 2,
            },
          },
        ],
      },
      false,
    ),
  );
  await idle(red);

  await probe.evaluate(({ stage, room, overlay }) => {
    stage.configure('male', true);
    stage.show({ layers: [room, overlay] }, false);
  });
  await idle(green);
  await probe.evaluate(({ stage, room }) => {
    stage.configure('male', false);
    stage.show(
      { layers: [room], removals: [{ id: 'overlay', delay: 0.1, fade: 0.1 }] },
      false,
    );
  });
  await idle(red);
  expect(await probe.evaluate((p) => p.stage.diagnostics.loaded)).toEqual([
    'room',
  ]);
  await probe.evaluate((p) => p.stage.dispose());
});

test('a dropped overlay reports once without redrawing and can be retried', async ({
  page,
}) => {
  const probe = await setup(page);
  const drop = Promise.withResolvers<void>();
  await page.route(
    '**/overlay.svg',
    async (route) => {
      await drop.promise;
      await route.abort('connectionreset');
    },
    { times: 1 },
  );
  const show = () =>
    probe.evaluate(({ stage, room, overlay }) =>
      stage.show({ layers: [room, overlay] }, true),
    );
  await show();
  const pending = await probe.evaluate((p) => p.frames());
  drop.resolve();
  expect(pending).toMatchObject({
    running: false,
    polling: false,
    rgb: [255, 0, 0],
    errors: [],
  });
  await expect
    .poll(() => probe.evaluate((p) => p.stage.diagnostics.pending))
    .toEqual([]);
  expect(await probe.evaluate((p) => p.frames())).toEqual({
    ...pending,
    errors: [expect.any(String)],
  });

  await page.route('**/overlay.svg', (route) =>
    route.fulfill(overlayImage('lime')),
  );
  await show();
  await expect
    .poll(() => probe.evaluate((p) => p.sample()))
    .toMatchObject({
      running: false,
      polling: false,
      rgb: [0, 255, 0],
      errors: [expect.any(String)],
    });
  await probe.evaluate((p) => p.stage.dispose());
});

test('a reused sprite ID loads the new texture without waiting for the old one', async ({
  page,
}) => {
  const probe = await setup(page);
  const old = Promise.withResolvers<void>();
  await page.route('**/overlay.svg', async (route) => {
    await old.promise;
    await route.fulfill(overlayImage('lime'));
  });
  await page.route('**/replacement.svg', (route) =>
    route.fulfill(overlayImage('blue')),
  );
  const requested = page.waitForRequest('**/overlay.svg');
  await probe.evaluate(({ stage, room, overlay }) =>
    stage.show({ layers: [room, overlay] }, true),
  );
  await requested;
  await probe.evaluate(({ stage, room, overlay }) =>
    stage.show({ layers: [room, { ...overlay, asset: 'replacement' }] }, true),
  );
  await expect
    .poll(() => probe.evaluate((p) => p.sample()))
    .toMatchObject({
      running: false,
      polling: false,
      rgb: [0, 0, 255],
      errors: [],
    });
  const before = await probe.evaluate((p) => p.sample());
  old.resolve();
  expect(await probe.evaluate((p) => p.frames())).toEqual(before);
  expect(await probe.evaluate((p) => p.stage.diagnostics.pending)).toEqual([]);
  await probe.evaluate((p) => p.stage.dispose());
});

test('a pending sprite keeps other motion running and wakes for its latest tween', async ({
  page,
}) => {
  const probe = await setup(page);
  const ready = Promise.withResolvers<void>();
  let requests = 0;
  await page.route('**/overlay.svg', async (route) => {
    requests++;
    await ready.promise;
    await route.fulfill(overlayImage('lime'));
  });
  const tween = {
    type: 'ShakePosition',
    args: { x: 10 },
    loop: 0,
    sourceRow: 2,
  };
  const requested = page.waitForRequest('**/overlay.svg');
  await probe.evaluate(
    ({ stage, room, overlay }, tween) =>
      stage.show({ layers: [{ ...room, tween }, overlay] }, false),
    tween,
  );
  await requested;
  expect(await probe.evaluate((p) => p.frames())).toMatchObject({
    running: true,
    polling: true,
    rgb: [255, 0, 0],
  });
  await probe.evaluate(
    ({ stage, room, overlay }, tween) =>
      stage.show({ layers: [room, { ...overlay, tween }] }, false),
    tween,
  );
  const waiting = await probe.evaluate((p) => p.frames());
  ready.resolve();
  expect(waiting).toMatchObject({ running: false, polling: false });
  await expect
    .poll(() => probe.evaluate((p) => p.sample()))
    .toMatchObject({
      running: true,
      polling: true,
      rgb: [0, 255, 0],
      errors: [],
    });
  const before = await probe.evaluate((p) => p.sample().renders);
  expect((await probe.evaluate((p) => p.frames())).renders).toBeGreaterThan(
    before,
  );
  expect(requests).toBe(1);
  await probe.evaluate((p) => p.stage.dispose());
});

test('idle graphics repaint on resize and WebGL restoration', async ({
  page,
}) => {
  const probe = await setup(page);
  await expect
    .poll(() => probe.evaluate((p) => p.sample().running))
    .toBe(false);
  const original = await probe.evaluate((p) => {
    p.host.style.width = '240px';
    return p.sample().renders;
  });
  await expect
    .poll(() => probe.evaluate((p) => p.sample()))
    .toMatchObject({
      running: false,
      width: 240,
      rgb: [255, 0, 0],
    });
  expect(await probe.evaluate((p) => p.sample().renders)).toBeGreaterThan(
    original,
  );
  const before = await probe.evaluate(({ gl, sample }) => {
    const count = sample().renders;
    // Pixi handles the loss event and requests restoration itself.
    gl.getExtension('WEBGL_lose_context')!.loseContext();
    return count;
  });
  await expect
    .poll(() => probe.evaluate((p) => p.sample().renders))
    .toBeGreaterThan(before);
  expect(await probe.evaluate((p) => p.frames())).toMatchObject({
    running: false,
    rgb: [255, 0, 0],
    errors: [],
  });
  await probe.evaluate((p) => p.stage.dispose());
});

test('loops, effects and character layers stay active until disposed', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const probe = await setup(page);
  const checks = await probe.evaluate(
    async ({ stage, room, frames, sample, host }) => {
      const running = [];
      for (const layers of [
        [
          {
            ...room,
            tween: {
              type: 'ShakePosition',
              args: { x: 10 },
              loop: 0,
              sourceRow: 2,
            },
          },
        ],
        [{ ...room, effect: 'unknown' }],
        [{ ...room, effect: 'SenCharEff_CommunStart_holo_01', effectDelay: 3 }],
        [room, { ...room, kind: 'character', id: 'narrator' }],
        [room, { ...room, kind: 'particle', id: 'dust' }],
      ]) {
        stage.show({ layers }, false);
        const before = sample().renders;
        const next = await frames();
        running.push(next.running && next.polling && next.renders > before);
      }
      const canvas = stage.app.view;
      stage.dispose();
      const count = sample().renders;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      return {
        running,
        disposed:
          (await frames()).renders === count && !host.querySelector('canvas'),
      };
    },
  );
  expect(checks).toEqual({
    running: [true, true, true, true, true],
    disposed: true,
  });
  expect(errors).toEqual([]);
});

test('unfocused GFL2 draws less while motion and timers continue', async ({
  page,
}) => {
  await page.clock.install();
  const probe = await setup(page);
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const scene = await probe.evaluateHandle(({ stage, room, sample }) => {
    document.hasFocus = () => false;
    stage.show(
      {
        layers: [
          {
            ...room,
            tween: {
              type: 'ShakePosition',
              args: { x: 10 },
              loop: 0,
              sourceRow: 2,
            },
          },
        ],
      },
      false,
    );
    let timers = 0;
    const interval = setInterval(() => timers++, 100);
    const x = new Set<number>();
    stage.app.ticker.add(() => x.add(stage.views.get('room').root.x));
    return { stage, sample, x, interval, timers: () => timers };
  });
  const renders = () => scene.evaluate((p) => p.sample().renders);
  const start = await renders();
  await page.clock.runFor(1000);
  const before = await renders();
  await scene.evaluate(({ stage, x }) => {
    x.clear();
    stage.frameRate.limitWhenUnfocused = true;
  });
  await page.clock.runFor(1000);
  const after = await renders();
  expect(before - start).toBeGreaterThan(50);
  expect(after - before).toBe(2);
  expect(await scene.evaluate((p) => p.x.size)).toBeGreaterThan(50);
  expect(await scene.evaluate((p) => p.timers())).toBe(20);
  await scene.evaluate(() => {
    document.hasFocus = () => true;
  });
  await page.clock.runFor(16);
  expect(await renders()).toBe(after + 1);
  await scene.evaluate(({ stage, interval }) => {
    clearInterval(interval);
    stage.dispose();
  });
  await page.clock.runFor(1000);
  expect(await renders()).toBe(after + 1);
});
