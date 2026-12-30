import { expect, test } from '@playwright/test';

test('GFL2 draws one complete frame per show and still renders late textures', async ({
  page,
}) => {
  await page.goto('/library');
  const result = await page.evaluate(async () => {
    const module = '/src/playback/gfl2/event-stage.ts';
    const { EventStage } = await import(module);
    const host = document.createElement('div');
    host.style.cssText = 'width:160px;height:90px';
    document.body.append(host);
    const program = {
      backgrounds: {
        red: { color: '#ff0000' },
        blue: { color: '#0000ff' },
        green: {
          url:
            'data:image/svg+xml,' +
            encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#00ff00"/></svg>',
            ),
        },
      },
      layers: {},
    };
    const errors: string[] = [];
    const stage = new EventStage(host, program, (message: string) =>
      errors.push(message),
    );
    try {
      // Isolate show and the texture completion from unrelated frame sources.
      stage.app.ticker.stop();
      stage.observer.disconnect();
      const renderer = stage.app.renderer;
      const gl: WebGLRenderingContext = renderer.gl;
      const render = renderer.render.bind(renderer);
      const frames: number[][] = [];
      renderer.render = (...args: unknown[]) => {
        render(...args);
        const pixel = new Uint8Array(4);
        gl.readPixels(
          gl.drawingBufferWidth / 2,
          gl.drawingBufferHeight / 2,
          1,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixel,
        );
        frames.push(Array.from(pixel.slice(0, 3)));
      };
      const red = {
        id: 'red',
        kind: 'background',
        layer: 'BgDefault',
        order: 0,
        x: 0,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        color: '#ffffff',
        alpha: 1,
        darkness: 0,
        fade: 0,
        delay: 0,
      };
      const blue = { ...red, id: 'blue', order: 1 };
      const show = (layers: (typeof red)[], instant: boolean) => {
        stage.show({ layers }, instant);
        return frames.splice(0);
      };
      const synchronous = {
        created: show([red, blue], true),
        moved: show([red, { ...blue, x: 1000 }], false),
        seek: show([red, blue], true),
        fading: show([red], false),
        removed: show([red], true),
        loading: show([{ ...red, id: 'green' }], true),
      };
      const deadline = performance.now() + 5000;
      while (stage.diagnostics.pending.length && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      return { synchronous, loaded: frames.at(-1), errors };
    } finally {
      stage.dispose();
      host.remove();
    }
  });
  expect(result.errors).toEqual([]);
  const red = [255, 0, 0];
  const blue = [0, 0, 255];
  expect(result.synchronous).toEqual({
    created: [blue],
    moved: [red],
    seek: [blue],
    fading: [blue],
    removed: [red],
    loading: [[0, 0, 0]],
  });
  expect(result.loaded).toEqual([0, 255, 0]);
});

test('GFL2 bypasses only pixel-aligned neutral sprite passes', async ({
  page,
}) => {
  await page.goto('/library');
  const result = await page.evaluate(async () => {
    const module = '/src/playback/gfl2/event-stage.ts';
    const { EventStage } = await import(module);
    const host = document.createElement('div');
    host.style.cssText = 'width:320px;height:180px';
    document.body.append(host);
    const errors: string[] = [];
    const stage = new EventStage(
      host,
      {
        backgrounds: {
          room: { color: '#204060' },
          overlay: {
            sourceScale: 4,
            url:
              'data:image/svg+xml,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="44"><rect width="100%" height="100%" fill="#ff8000"/><circle cx="38" cy="22" r="18" fill="lime"/></svg>',
              ),
          },
        },
        layers: {},
      },
      (message: string) => errors.push(message),
    );
    try {
      stage.observer.disconnect();
      const room = {
        id: 'room',
        kind: 'background',
        layer: 'BgDefault',
        order: 0,
        x: 0,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        color: '#ffffff',
        alpha: 1,
        darkness: 0,
        maskHeight: 0.2,
        fade: 0,
        delay: 0,
      };
      const overlay = {
        ...room,
        id: 'overlay',
        kind: 'sprite',
        order: 1,
        alpha: 0.5,
      };
      const show = (patch = {}) => {
        stage.show({ layers: [room, { ...overlay, ...patch }] }, false);
        stage.app.stop();
      };
      show({ color: '#123456' });
      show();
      const deadline = performance.now() + 5000;
      while (stage.diagnostics.pending.length && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));

      const gl: WebGLRenderingContext = stage.app.renderer.gl;
      const frame = () => {
        stage.app.render();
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
      const root = stage.views.get('overlay').root;
      const background = stage.views.get('room').root;
      const filtered: string[] = [];
      const differences: Record<string, number> = {};
      const sample = (name: string) => {
        const actual = frame();
        if (root.filters[0].enabled) filtered.push(name);
        // Replay with plain Containers and both matrices, as before the bypass.
        const roots = [background, root];
        const enabled = roots.map((layer) => layer.filters[0].enabled);
        for (const layer of roots) {
          layer.render = stage.world.render;
          layer.filters[0].enabled = true;
        }
        const reference = frame();
        roots.forEach((layer, i) => {
          delete layer.render;
          layer.filters[0].enabled = enabled[i];
        });
        let max = 0;
        for (let i = 0; i < actual.length; i++)
          max = Math.max(max, Math.abs(actual[i] - reference[i]));
        differences[name] = max;
      };
      sample('loaded');
      // Move the same view between frames without rebuilding the filters.
      root.x = 1.5;
      sample('fractional');
      root.x = 4;
      sample('aligned');
      for (const [name, patch] of Object.entries({
        scaled: { scaleX: 2, scaleY: 2 },
        rotated: { rotation: 12 },
        tinted: { color: '#ff8080' },
        dimmed: { shaders: { _Brightness: 0.7 } },
        shadow: { darkness: 0.5 },
        blur: { shaders: { _Radius: 3 } },
        neutral: {},
      })) {
        show(patch);
        sample(name);
      }
      return {
        background: background.filters[0].enabled,
        filtered,
        differences,
        errors,
      };
    } finally {
      stage.dispose();
      host.remove();
    }
  });
  expect(result.errors).toEqual([]);
  expect(result.background).toBe(false);
  expect(result.filtered).toEqual([
    'fractional',
    'rotated',
    'tinted',
    'dimmed',
    'shadow',
    'blur',
  ]);
  // Skipping the RGBA8 intermediate can change rounding by one level.
  for (const [name, difference] of Object.entries(result.differences))
    expect(difference, name).toBeLessThanOrEqual(
      result.filtered.includes(name) ? 0 : 1,
    );
});
