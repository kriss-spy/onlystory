import { expect, test } from '@playwright/test';

for (const { effect, duration, layers } of [
  {
    effect: 'snow',
    duration: 8000,
    layers: [
      { tile: '197px 251px', dx: -197, dy: 251 },
      { tile: '109px 173px', dx: -109, dy: 173 },
    ],
  },
  {
    effect: 'sparks',
    duration: 4000,
    layers: [
      { tile: '223px 281px', dx: -23, dy: -281 },
      { tile: '139px 173px', dx: 31, dy: -173 },
    ],
  },
]) {
  test(`GFL1 ${effect} keeps both patterns aligned through drift, wrap and reduced motion`, async ({
    page,
  }) => {
    // Exercise the reader stylesheet without requiring an imported story.
    await page.setContent(`<div class="stage gfl1-stage" style="height:459px">
      <div class="gfl1-${effect}"></div></div>`);
    await page.addStyleTag({ path: 'src/styles.css' });
    const weather = page.locator(`.gfl1-${effect}`);
    await expect(weather).toHaveCSS('pointer-events', 'none');
    await expect(weather).toHaveCSS('overflow', 'clip');

    const phases = await weather.evaluate((element, duration) => {
      const animations = element.getAnimations({ subtree: true });
      for (const animation of animations) animation.pause();
      return [0, 0.25, 1].map((phase) => {
        for (const animation of animations)
          animation.currentTime = duration * phase;
        return ['::before', '::after'].map((pseudo) => {
          const style = getComputedStyle(element, pseudo);
          const matrix = new DOMMatrix(style.transform);
          return {
            tile: style.backgroundSize,
            // The overscan mustn't shift either pattern's starting point.
            x: parseFloat(style.left) + parseFloat(style.backgroundPositionX),
            y: parseFloat(style.top) + parseFloat(style.backgroundPositionY),
            dx: matrix.e,
            dy: matrix.f,
          };
        });
      });
    }, duration);
    expect(phases).toEqual(
      [0, 0.25, 0].map((progress) =>
        layers.map(({ tile, dx, dy }) => ({
          tile,
          x: 0,
          y: effect === 'snow' ? -dy : 0,
          dx: progress ? dx * progress : 0,
          dy: progress ? dy * progress : 0,
        })),
      ),
    );

    const expectStill = async () => {
      expect(
        await weather.evaluate(
          (element) => element.getAnimations({ subtree: true }).length,
        ),
      ).toBe(0);
      for (const pseudo of ['::before', '::after']) {
        expect(
          await weather.evaluate(
            (element, pseudo) =>
              getComputedStyle(element, pseudo).backgroundImage,
            pseudo,
          ),
        ).toContain('radial-gradient');
      }
    };
    await page
      .locator('.stage')
      .evaluate((stage) => stage.classList.add('gfl1-static'));
    await expectStill();
    await page
      .locator('.stage')
      .evaluate((stage) => stage.classList.remove('gfl1-static'));
    await page.evaluate(
      () => (document.documentElement.dataset.motion = 'reduced'),
    );
    await expectStill();
    await page.evaluate(() => delete document.documentElement.dataset.motion);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectStill();
  });
}
