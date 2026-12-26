import type { Gfl1Frame } from './story';

export function playMontage(
  flash: NonNullable<Gfl1Frame['flash']>,
  showStep: (step: number) => void,
) {
  const animated = flash.backgrounds.length > 1 || flash.portraits.length > 1;
  const period = 1000 / Math.max(1, Math.min(8, flash.rate));
  let reducedMotion = false;
  let step = -1;
  let cycle: number | undefined;

  function showFirstFrame() {
    clearInterval(cycle);
    step = 0;
    showStep(step);
    if (animated && !reducedMotion)
      cycle = window.setInterval(() => showStep(++step), period);
  }

  function stop() {
    clearTimeout(start);
    clearTimeout(end);
    clearInterval(cycle);
    step = -1;
  }

  showStep(-1);
  const start = window.setTimeout(
    showFirstFrame,
    Math.max(0, flash.delay) * 1000,
  );
  const end = window.setTimeout(
    () => {
      stop();
      showStep(-1);
    },
    Math.max(0.1, flash.duration + flash.delay) * 1000,
  );

  return {
    stop,
    // Motion changes affect cycling, never the source delay or deadline.
    setReducedMotion(value: boolean) {
      reducedMotion = value;
      if (step >= 0) showFirstFrame();
    },
  };
}
