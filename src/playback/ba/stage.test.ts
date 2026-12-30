import { afterEach, expect, it, vi } from 'vitest';
import {
  Animation,
  AnimationState,
  BoneData,
  SkeletonBinary,
  SkeletonData,
} from '@esotericsoftware/spine-webgl';
import { BaStage } from './stage';
import { applyBaRow, initialBaState } from './state';

const clear = vi.fn();
const clearRect = vi.fn();
const drawSkeleton = vi.fn();

vi.mock('@esotericsoftware/spine-webgl', async (original) => ({
  ...(await original<typeof import('@esotericsoftware/spine-webgl')>()),
  ManagedWebGLRenderingContext: class {
    gl = { viewport: vi.fn(), clearColor: vi.fn(), clear };
    dispose() {}
  },
  SceneRenderer: class {
    camera = {
      setViewport: vi.fn(),
      position: { set: vi.fn() },
      update: vi.fn(),
    };
    begin() {}
    drawSkeleton = drawSkeleton;
    end() {}
    dispose() {}
  },
}));
vi.mock('./resources', () => ({ baResource: async () => new Response('') }));
vi.mock('./overlays', () => ({
  BaOverlays: class {
    prepare() {}
    show() {}
    finish() {}
    dispose() {}
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  function tick(count = 1) {
    for (let i = 0; i < count; i++) {
      expect(frames.size).toBe(1);
      const [id, callback] = [...frames][0];
      frames.delete(id);
      now += 41;
      callback(now);
    }
  }
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe() {
        resize = () => this.callback([{} as ResizeObserverEntry], this);
      }
      unobserve() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('getComputedStyle', () => ({ transform: 'none' }));
  const element = () => ({
    style: { filter: '' },
    dataset: {},
    clientWidth: 640,
    clientHeight: 360,
    setAttribute: vi.fn(),
    append: vi.fn(),
    remove: vi.fn(),
    replaceChildren: vi.fn(),
    getAnimations: () => [],
    getContext: () => ({ clearRect }),
    toDataURL: () => 'data:image/png,',
  });
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), { createElement: element }),
  );

  // Exercise real Spine animation state without requiring the private library.
  const data = new SkeletonData();
  data.bones.push(new BoneData(0, 'root', null));
  data.animations.push(new Animation('Idle_01', [], 1));
  data.width = data.height = 100;
  vi.spyOn(SkeletonBinary.prototype, 'readSkeletonData').mockReturnValue(data);
  const model = { name: 'test', atlas: '', skeleton: '', pages: [] };
  const host = Object.assign(new EventTarget(), element());
  const stage = new BaStage(host as unknown as HTMLDivElement, {
    version: 1,
    gameVersion: 'test',
    backgrounds: { 1: { ...model, renderer: 'spine', animation: 'Idle_01' } },
    characters: { test: { ...model, model: 'test', signal: false } },
    music: {},
    sounds: {},
    voices: {},
    emotions: {},
    effects: {},
    transitions: {},
    files: [],
  });
  const canvas: HTMLCanvasElement = host.replaceChildren.mock.calls[0][1];
  await stage.prepare();
  return { stage, frames, tick, host, canvas, resize, disconnect };
}

it('limits unfocused Spine draws without slowing the scene clock', async () => {
  const { stage, frames, tick, host, canvas, resize } = await setup();
  let focused = false;
  document.hasFocus = () => focused;
  const update = vi.spyOn(AnimationState.prototype, 'update');
  stage.show({ ...initialBaState(), background: 1 });
  tick(26);
  expect(drawSkeleton).toHaveBeenCalledTimes(26);
  stage.frameRate.limitWhenUnfocused = true;
  for (let cycle = 0; cycle < 2; cycle++) {
    focused = false;
    drawSkeleton.mockClear();
    update.mockClear();
    tick(26);
    expect(update).toHaveBeenCalledTimes(26);
    expect(drawSkeleton).toHaveBeenCalledTimes(2);
    focused = true;
    tick();
    expect(drawSkeleton).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenLastCalledWith(0.041);
  }
  focused = false;
  tick(2);
  host.clientWidth = 800;
  resize();
  tick();
  expect(canvas.width).toBe(800);
  stage.show(initialBaState());
  tick();
  expect(frames.size).toBe(0);
  stage.show({ ...initialBaState(), background: 1 });
  tick(2);
  stage.dispose();
  expect(frames.size).toBe(0);
});

it.each([false, true])(
  'sleeps after clearing static layers and wakes once per resize or show (reduced %s)',
  async (reduced) => {
    const { stage, frames, tick, host, canvas, resize, disconnect } =
      await setup();
    stage.configure(reduced);
    stage.show(initialBaState(), true);
    stage.show(initialBaState(), true);
    clear.mockClear();
    tick();
    expect(clear).toHaveBeenCalledOnce();
    expect(clearRect).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(0);

    host.clientWidth = 800;
    resize();
    tick();
    expect(canvas.width).toBe(800);
    expect(frames.size).toBe(0);

    stage.show(initialBaState());
    expect(frames.size).toBe(1);
    stage.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
    resize();
    expect(frames.size).toBe(0);
  },
);

it('freezes and resumes a Spine background without another show', async () => {
  const { stage, frames, tick, resize, host } = await setup();
  stage.show(initialBaState());
  tick();
  expect(frames.size).toBe(0);
  stage.configure(true);
  stage.show({ ...initialBaState(), background: 1 });
  tick();
  expect(stage.diagnostics.spineBackground?.frames).toBe(1);
  expect(frames.size).toBe(0);
  resize();
  tick();
  expect(stage.diagnostics.spineBackground?.frames).toBe(2);
  expect(frames.size).toBe(0);
  host.dispatchEvent(new Event('webglcontextrestored'));
  tick();
  expect(stage.diagnostics.spineBackground?.frames).toBe(3);
  expect(frames.size).toBe(0);
  stage.configure(false);
  tick(3);
  expect(stage.diagnostics.spineBackground?.frames).toBe(6);
  stage.show(initialBaState());
  tick();
  expect(frames.size).toBe(0);
  stage.dispose();
});

it('keeps shaking until the last transform reset', async () => {
  const { stage, frames, tick, canvas } = await setup();
  stage.show({ ...initialBaState(), shake: true });
  tick(14); // 574 ms into the 600 ms shake
  expect(canvas.style.transform).toContain('translateX');
  tick();
  expect(canvas.style.transform).toBe('');
  expect(frames.size).toBe(0);
  stage.dispose();
});

it.each([false, true])(
  'draws an actor exit and clears all three layers (reduced %s)',
  async (reduced) => {
    const { stage, frames, tick } = await setup();
    stage.show(initialBaState());
    tick();
    const row = {
      row: 1,
      ScriptKr: '3;test;',
      TextJp: '',
      BGName: 0,
      BGMId: 0,
      Sound: '',
      Transition: 0,
      BGEffect: 0,
    };
    const visible = applyBaRow(initialBaState(), row);
    stage.show(visible);
    tick(2);
    expect(drawSkeleton).toHaveBeenCalledTimes(2);
    stage.show(applyBaRow(visible, { ...row, ScriptKr: '#3;d' }));
    stage.configure(reduced);
    tick(14);
    expect(drawSkeleton).toHaveBeenCalledTimes(16);
    tick();
    expect(frames.size).toBe(0);
    expect(clear.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      drawSkeleton.mock.invocationCallOrder.at(-1)!,
    );
    expect(clearRect.mock.invocationCallOrder.at(-2)).toBeGreaterThan(
      drawSkeleton.mock.invocationCallOrder.at(-1)!,
    );
    stage.dispose();
  },
);
