import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page) {
  await page.goto('/library');
  return page.evaluateHandle(async () => {
    const module = '/src/playback/gfl2/event-stage.ts';
    const { EventStage } = await import(module);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;width:240px;height:160px';
    document.body.append(host);
    const image = (color: string, width = 1280, height = 720) => ({
      url:
        'data:image/svg+xml,' +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/><circle cx="25%" cy="55%" r="30%" fill="#afc"/></svg>`,
        ),
    });
    const errors: string[] = [];
    const stage = new EventStage(
      host,
      {
        backgrounds: {
          room: image('#f82'),
          actor: image('#11f', 130, 210),
          late: { url: '/late.svg' },
        },
        layers: {},
      },
      (error: string) => errors.push(error),
    );
    stage.observer.disconnect();
    const room = {
      id: 'room',
      kind: 'background',
      layer: 'BgDefault',
      order: 1,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      color: '#f1d7b7',
      alpha: 1,
      darkness: 0.6,
      maskHeight: 0.2,
      shaders: { _Radius: 4 },
      fade: 0,
      delay: 0,
      sourceRow: 1,
    };
    const actor = {
      ...room,
      id: 'actor',
      kind: 'sprite',
      order: 2,
      shaders: {},
      darkness: 0,
      tween: {
        type: 'ShakePosition',
        args: { x: 330, time: 5 },
        loop: 0,
        sourceRow: 2,
      },
    };
    const show = (background = {}, foreground = {}, zoom = {}) => {
      stage.show(
        {
          layers: [
            { ...room, ...background },
            { ...actor, ...foreground },
          ],
          zoom,
        },
        false,
      );
      stage.app.stop();
    };
    const ready = async () => {
      while (stage.diagnostics.pending.length)
        await new Promise((resolve) => setTimeout(resolve, 10));
      if (errors.length) throw new Error(errors.join('\n'));
    };
    const frame = () => {
      stage.app.render();
      const gl: WebGLRenderingContext = stage.app.renderer.gl;
      const pixels = new Uint8Array(
        gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
      );
      gl.readPixels(
        0,
        0,
        gl.drawingBufferWidth,
        gl.drawingBufferHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels,
      );
      return pixels;
    };
    const cached = () => stage.app.stage.children[0].texture?.baseTexture;
    show();
    await ready();
    stage.tick();
    return { stage, host, show, ready, frame, cached };
  });
}

test.use({ deviceScaleFactor: 1.25 });

test('the settled blur matches live pixels while the sprite moves', async ({
  page,
}) => {
  const probe = await setup(page);
  const result = await probe.evaluate(
    ({ stage, host, show, frame, cached }) => {
      const first = cached();
      const motion = stage.views.get('actor').motion;
      motion.start = performance.now() - 312.5;
      stage.tick();
      const before = frame();
      motion.start = performance.now() - 937.5;
      stage.tick();
      const moved = frame();
      const reused = first === cached();
      const matches = (pixels: Uint8Array) => {
        stage.clearBackdrop();
        const live = frame();
        return live.every((value, i) => pixels[i] === value);
      };
      const original = matches(moved);
      show({ rotation: 8, alpha: 0.8 }, {}, { scale: 1.22, x: 10, y: 44 });
      stage.tick();
      const zoomed = cached();
      host.style.width = '289px';
      stage.resize();
      const invalidated = zoomed.destroyed && !cached();
      stage.tick();
      const final = cached();
      const sameAfterResize = matches(frame());
      stage.tick();
      const disposed = cached();
      stage.dispose();
      return {
        reused,
        original,
        moved: before.some((value, i) => moved[i] !== value),
        sameAfterResize,
        released:
          first.destroyed &&
          invalidated &&
          final.destroyed &&
          disposed.destroyed,
      };
    },
  );
  expect(result).toEqual({
    reused: true,
    original: true,
    moved: true,
    sameAfterResize: true,
    released: true,
  });
});

test('pending images, layer order, fades and motion keep the live path', async ({
  page,
}) => {
  const gate = Promise.withResolvers<void>();
  await page.route('**/late.svg', async (route) => {
    await gate.promise;
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="lime"/></svg>',
    });
  });
  const probe = await setup(page);
  const live = await probe.evaluate(({ stage, show, cached }) => {
    const results = [];
    const first = cached();
    for (const [room, actor] of [
      [{}, { order: 0 }],
      [{}, { tween: undefined }],
      [{ shaders: {} }, {}],
      [{ effect: 'unknown' }, {}],
      [
        {
          tween: {
            type: 'MoveTo',
            args: { x: 25, time: 5 },
            loop: 1,
            sourceRow: 3,
          },
        },
        {},
      ],
      [{ alpha: 0.5, fade: 1, delay: 1 }, {}],
      [{ asset: 'late' }, {}],
    ]) {
      show(room, actor);
      stage.tick();
      results.push(!cached());
    }
    return (
      first.destroyed &&
      results.every(Boolean) &&
      stage.diagnostics.pending.includes('room')
    );
  });
  gate.resolve();
  expect(live).toBe(true);
  const replaced = await probe.evaluate(
    async ({ stage, ready, frame, cached }) => {
      await ready();
      stage.tick();
      const pixels = frame();
      const green = pixels.some(
        (value, i) => i % 4 === 1 && value > 100 && pixels[i - 1] === 0,
      );
      const active = !!cached();
      stage.dispose();
      return { green, active };
    },
  );
  expect(replaced).toEqual({ green: true, active: true });
});

test('WebGL recovery replaces the lost blur before playback continues', async ({
  page,
}) => {
  const probe = await setup(page);
  const result = await probe.evaluate(async ({ stage, cached, frame }) => {
    const first = cached();
    const { view, renderer } = stage.app;
    const restored = new Promise<void>((resolve) =>
      view.addEventListener('webglcontextrestored', () => resolve(), {
        once: true,
      }),
    );
    renderer.gl.getExtension('WEBGL_lose_context').loseContext();
    await restored;
    stage.app.stop();
    stage.tick();
    const replaced = first.destroyed && !!cached();
    const pixels = frame();
    stage.clearBackdrop();
    const live = frame();
    stage.dispose();
    return {
      replaced,
      painted: pixels[4 * 300 * 80] > 0,
      same: pixels.every((value, i) => live[i] === value),
    };
  });
  expect(result).toEqual({ replaced: true, painted: true, same: true });
});

test('a superseded request cannot supply the cached background', async ({
  page,
}) => {
  const gate = Promise.withResolvers<void>();
  await page.route('**/late.svg', async (route) => {
    await gate.promise;
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>',
    });
  });
  const probe = await setup(page);
  const request = page.waitForRequest('**/late.svg');
  await probe.evaluate(({ show }) => show({ asset: 'late' }));
  await request;
  await probe.evaluate(({ show }) => show());
  gate.resolve();
  const current = await probe.evaluate(async ({ stage, ready, cached }) => {
    await ready();
    stage.tick();
    const valid =
      !!cached() &&
      stage.views.get('room').url === stage.program.backgrounds.room.url;
    stage.dispose();
    return valid;
  });
  expect(current).toBe(true);
});
