import {
  AnimationState,
  AnimationStateData,
  AttachmentTimeline,
  AtlasAttachmentLoader,
  GLTexture,
  ManagedWebGLRenderingContext,
  Physics,
  RotateTimeline,
  ScaleTimeline,
  SceneRenderer,
  Skeleton,
  SkeletonBinary,
  TextureAtlas,
  type Timeline,
  TranslateTimeline,
} from '@esotericsoftware/spine-webgl';
import type { BaSpineBackgroundAsset } from './types';
import { baResource } from './resources';

interface Background {
  asset: BaSpineBackgroundAsset;
  atlas: TextureAtlas;
  skeleton: Skeleton;
  animation: AnimationState;
  constant: boolean;
}

// Each model plays a single looping track without mixing. Require the same
// value from time zero through every key, including the loop boundary.
function constantTimeline(timeline: Timeline) {
  const { frames } = timeline;
  if (frames[0] !== 0) return false;
  if (timeline instanceof AttachmentTimeline)
    return timeline.attachmentNames.every(
      (name) => name === timeline.attachmentNames[0],
    );
  if (
    !(timeline instanceof TranslateTimeline) &&
    !(timeline instanceof ScaleTimeline) &&
    !(timeline instanceof RotateTimeline)
  )
    return false;
  // Spine 4.2 stores one curve tag per key followed by any Bezier data.
  // Only accept stepped keys (1). Equal endpoints alone can hide motion.
  const curves = timeline['curves'];
  if (
    curves?.length !== timeline.getFrameCount() ||
    !curves.every((v) => v === 1)
  )
    return false;
  const stride = timeline.getFrameEntries();
  return frames.every(
    (v, i) =>
      Number.isFinite(v) && (i % stride === 0 || v === frames[i % stride]),
  );
}

/** Native Spine backgrounds remain animated behind the scenario character layer. */
export class BaSpineBackground {
  private canvas = document.createElement('canvas');
  private context: ManagedWebGLRenderingContext;
  private renderer: SceneRenderer;
  private models = new Map<number, Background>();
  private active = 0;
  private urls: string[] = [];
  private disposed = false;
  private frames = 0;
  private retained?: { model: Background; viewportWidth: number };
  private invalidate = () => {
    this.retained = undefined;
  };
  constructor(
    private host: HTMLElement,
    private signal: AbortSignal,
  ) {
    this.canvas.className = 'ba-spine-background';
    Object.assign(this.canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      display: 'none',
    });
    host.append(this.canvas);
    this.context = new ManagedWebGLRenderingContext(this.canvas, {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    this.renderer = new SceneRenderer(this.canvas, this.context);
  }
  async prepare(id: number, asset: BaSpineBackgroundAsset) {
    const [text, bytes] = await Promise.all([
      baResource(asset.atlas, this.signal).then((response) => response.text()),
      baResource(asset.skeleton, this.signal).then((response) =>
        response.arrayBuffer(),
      ),
    ]);
    if (this.disposed) return;
    const atlas = new TextureAtlas(text);
    try {
      for (const page of atlas.pages) {
        const path = asset.pages.find(
          (url) => url.split('/').at(-1) === page.name,
        );
        if (!path)
          throw new Error(
            `Missing animated background texture: ${asset.name} ${page.name}`,
          );
        const blob = await (await baResource(path, this.signal)).blob();
        this.signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        this.urls.push(url);
        const image = new Image();
        image.src = url;
        await image.decode();
        if (this.disposed) throw new Error('Animated background disposed.');
        page.setTexture(new GLTexture(this.context, image));
      }
      const data = new SkeletonBinary(
        new AtlasAttachmentLoader(atlas),
      ).readSkeletonData(new Uint8Array(bytes));
      const clip = data.findAnimation(asset.animation);
      if (!clip)
        throw new Error(
          `Original background animation unavailable: ${asset.name} ${asset.animation}`,
        );
      const skeleton = new Skeleton(data);
      const animation = new AnimationState(new AnimationStateData(data));
      animation.setAnimation(0, asset.animation, true);
      animation.apply(skeleton);
      const constant =
        !data.physicsConstraints.length &&
        clip.timelines.length > 0 &&
        clip.timelines.every(constantTimeline);
      if (constant) {
        this.canvas.addEventListener('webglcontextrestored', this.invalidate, {
          signal: this.signal,
        });
        document.addEventListener('visibilitychange', this.invalidate, {
          signal: this.signal,
        });
      }
      this.models.set(id, { asset, atlas, skeleton, animation, constant });
    } catch (error) {
      atlas.dispose();
      throw error;
    }
  }
  show(id: number) {
    this.invalidate();
    this.canvas.style.display = this.models.has(id) ? 'block' : 'none';
    this.active = this.models.has(id) ? id : 0;
  }
  capture() {
    const frame = document.createElement('canvas');
    frame.width = this.canvas.width;
    frame.height = this.canvas.height;
    const context = frame.getContext('2d');
    if (!context) {
      const image = new Image();
      image.src = this.canvas.toDataURL('image/png');
      return image;
    }
    context.drawImage(this.canvas, 0, 0);
    return frame;
  }
  draw(delta: number, reduced: boolean, paint = true) {
    const model = this.models.get(this.active);
    if (!model || this.disposed) return false;
    const width = Math.max(1, this.host.clientWidth),
      height = Math.max(1, this.host.clientHeight);
    const ratio = Math.min(2, devicePixelRatio || 1);
    if (
      this.canvas.width !== Math.round(width * ratio) ||
      this.canvas.height !== Math.round(height * ratio)
    ) {
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.invalidate();
    }
    const viewportWidth = (1080 * width) / height;
    const scale =
      Math.max(
        viewportWidth / model.skeleton.data.width,
        1080 / model.skeleton.data.height,
      ) *
      1.1 *
      (model.asset.scale ?? 1);
    const x = viewportWidth / 2 + (model.asset.x ?? 0) * scale;
    const y = (model.asset.y ?? 0) * scale;
    // The drawing buffer is preserved. Keep the active-background result
    // for the stage clock, even when no GPU work is needed this tick.
    if (
      this.retained?.model === model &&
      this.retained.viewportWidth === viewportWidth &&
      model.skeleton.scaleX === scale &&
      model.skeleton.x === x &&
      model.skeleton.y === y
    )
      return true;
    this.context.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.renderer.camera.setViewport(viewportWidth, 1080);
    this.renderer.camera.position.set(viewportWidth / 2, 540, 0);
    this.renderer.camera.update();
    model.skeleton.scaleX = model.skeleton.scaleY = scale;
    model.skeleton.x = x;
    model.skeleton.y = y;
    model.animation.update(reduced ? 0 : delta);
    model.animation.apply(model.skeleton);
    model.skeleton.update(reduced ? 0 : delta);
    model.skeleton.updateWorldTransform(Physics.update);
    if (!paint) return true;
    this.context.gl.clearColor(0, 0, 0, 0);
    this.context.gl.clear(this.context.gl.COLOR_BUFFER_BIT);
    this.renderer.begin();
    this.renderer.drawSkeleton(
      model.skeleton,
      model.atlas.pages[0]?.pma ?? true,
    );
    this.renderer.end();
    if (model.constant) this.retained = { model, viewportWidth };
    this.frames++;
    return true;
  }
  get diagnostics() {
    return {
      active: this.active,
      models: this.models.size,
      frames: this.frames,
    };
  }
  dispose() {
    this.disposed = true;
    this.invalidate();
    document.removeEventListener('visibilitychange', this.invalidate);
    for (const model of this.models.values()) model.atlas.dispose();
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.models.clear();
    this.renderer.dispose();
    this.context.dispose();
    this.canvas.remove();
  }
}
