import { afterEach, expect, it, vi } from 'vitest';
import {
  AtlasAttachmentLoader,
  SkeletonBinary,
  SkeletonJson,
  TextureAtlas,
} from '@esotericsoftware/spine-webgl';
import { BaSpineBackground } from './background-spine';

const clear = vi.fn();
const drawSkeleton = vi.fn();
vi.mock('@esotericsoftware/spine-webgl', async (original) => ({
  ...(await original<typeof import('@esotericsoftware/spine-webgl')>()),
  ManagedWebGLRenderingContext: class {
    gl = { viewport() {}, clearColor() {}, clear };
    dispose() {}
  },
  SceneRenderer: class {
    camera = { setViewport() {}, position: { set() {} }, update() {} };
    begin() {}
    drawSkeleton = drawSkeleton;
    end() {}
    dispose() {}
  },
}));
vi.mock('./resources', () => ({ baResource: async () => new Response('') }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function setup(kind = 'constant') {
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    remove() {},
    toDataURL: () => 'frame',
  });
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      createElement: () => canvas,
    }),
  );
  vi.stubGlobal('devicePixelRatio', 1);
  const host = { clientWidth: 320, clientHeight: 180, append() {} };
  const background = new BaSpineBackground(
    host as unknown as HTMLElement,
    new AbortController().signal,
  );
  // Parse authored keys with the real runtime. Only the file format and
  // WebGL boundary are substituted.
  const key = { x: 5, y: -1, curve: 'stepped' };
  const data = new SkeletonJson(
    new AtlasAttachmentLoader(new TextureAtlas('')),
  ).readSkeletonData({
    skeleton: { width: 320, height: 180 },
    bones: [{ name: 'root' }],
    slots: [{ name: 'eyes', bone: 'root' }],
    physics: kind === 'physics' ? [{ name: 'wind', bone: 'root' }] : [],
    animations: {
      loop: {
        slots: {
          eyes: {
            attachment: [
              { name: null },
              { time: 2, name: kind === 'attachment' ? 'closed' : null },
            ],
          },
        },
        bones: {
          root: {
            translate: [
              { ...key, time: kind === 'late start' ? 0.5 : 0 },
              { ...key, time: 1, y: kind === 'middle key' ? -1.001 : -1 },
              { ...key, time: 2 },
            ],
            scale: [{ x: 2, y: 2 }],
            rotate: [
              { curve: kind === 'Bezier' ? [0.5, 90, 1.5, 90] : 'stepped' },
              { time: 2 },
            ],
            shear: kind === 'unsupported' ? [{ x: 1 }] : [],
          },
        },
      },
    },
  });
  vi.spyOn(SkeletonBinary.prototype, 'readSkeletonData').mockReturnValue(data);
  const asset = {
    renderer: 'spine' as const,
    name: 'test',
    atlas: '',
    skeleton: '',
    pages: [],
    animation: 'loop',
    x: 0,
    y: 0,
    scale: 1,
  };
  await background.prepare(1, asset);
  background.show(1);
  return { background, canvas, host, asset };
}

it('keeps the active frame across loops and redraws after each invalidation', async () => {
  const { background, canvas, host, asset } = await setup();
  let frames = 0;
  function redraw() {
    expect(background.draw(0, true)).toBe(true);
    expect(background.draw(2.1, false)).toBe(true);
    expect(background.diagnostics.frames).toBe(++frames);
    expect(clear).toHaveBeenCalledTimes(frames);
    expect(drawSkeleton).toHaveBeenCalledTimes(frames);
    expect(background.capture()).toBe('frame');
  }
  redraw();
  host.clientWidth = 400;
  redraw();
  vi.stubGlobal('devicePixelRatio', 0.5);
  redraw();
  // Same rounded buffer width, different camera aspect ratio.
  host.clientWidth = 399;
  redraw();
  asset.scale = 1.5;
  redraw();
  asset.x = 30;
  redraw();
  asset.y = -10;
  redraw();
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  redraw();
  document.dispatchEvent(new Event('visibilitychange'));
  redraw();
  background.show(1);
  redraw();
  await background.prepare(2, asset);
  background.show(2);
  redraw();
  background.show(0);
  expect(background.draw(1, false)).toBe(false);
  expect(background.capture()).toBe('');
  background.show(1);
  redraw();
  background.dispose();
  expect(background.draw(1, false)).toBe(false);
});

it.each([
  'middle key',
  'late start',
  'Bezier',
  'attachment',
  'unsupported',
  'physics',
])(
  'continues rendering a track with %s even during a still interval',
  async (kind) => {
    const { background } = await setup(kind);
    for (let i = 0; i < 5; i++) background.draw(1 / 60, false);
    expect(background.diagnostics.frames).toBe(5);
    expect(drawSkeleton).toHaveBeenCalledTimes(5);
    background.dispose();
  },
);
