import { type Application, UPDATE_PRIORITY } from 'pixi.js';
import type { Live2DModel } from 'pixi-live2d-display/cubism4';
import { SceneFrameRate } from './scene-frame-rate';

// Live2DModel.update queues time for _render. Consume it even on skipped
// frames so physics and facial motion never receive half a second at once.
export function advanceLive2D(model: Live2DModel) {
  if (!model.visible || model.alpha <= 0 || !model.deltaTime) return;
  model.internalModel.update(model.deltaTime, model.elapsedTime);
  model.deltaTime = 0;
}

export function pixiFrameRate(
  app: Application,
  onSkip: () => void,
  playingVideo?: () => boolean,
) {
  const rate = new SceneFrameRate();
  // Replace only this application's automatic render listener. Keep Pixi's
  // update order, explicit renders and the final frame when tick() stops it.
  app.ticker.remove(app.render, app);
  app.ticker.add(
    () => {
      if (!app.ticker.started || playingVideo?.() || rate.shouldDraw())
        app.render();
      else onSkip();
    },
    app,
    UPDATE_PRIORITY.LOW,
  );
  return rate;
}
