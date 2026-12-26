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
