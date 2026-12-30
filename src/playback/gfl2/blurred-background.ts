import {
  type Application,
  type Container,
  Renderer,
  RenderTexture,
  SCALE_MODES,
  Sprite,
} from 'pixi.js';

export function captureBlurredBackground(app: Application, root: Container) {
  const { renderer, screen } = app;
  // One RGBA8 target, at most 16 MiB. Keep the live filters on larger canvases.
  if (
    !(renderer instanceof Renderer) ||
    renderer.width > 4096 ||
    renderer.height > 4096 ||
    renderer.width * renderer.height > 4 * 1024 * 1024 ||
    renderer.context.isLost
  )
    return;

  // Include the scene zoom and the last tick of any completed tween. Rendering
  // root normally would replace its parent transform with the identity.
  root.getBounds();
  const renderTexture = RenderTexture.create({
    width: screen.width,
    height: screen.height,
    resolution: renderer.resolution,
    scaleMode: SCALE_MODES.NEAREST,
  });
  renderer.render(root, {
    renderTexture,
    clear: true,
    skipUpdateTransform: true,
  });
  const sprite = new Sprite(renderTexture);
  app.stage.addChildAt(sprite, 0);
  root.renderable = false;
  return () => {
    root.renderable = true;
    sprite.destroy({ texture: true, baseTexture: true });
  };
}
