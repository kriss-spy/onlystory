import { expect, test, type Page } from '@playwright/test';

const effects = [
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
];

for (const { effect, duration, layers } of effects) {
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

async function checkLayerLimits(page: Page, lowMemory: boolean) {
  await page.setContent(`<div class="stage gfl1-stage" ${lowMemory ? 'data-low-memory' : ''} style="width:100vw;height:100vh">
    <div class="gfl1-sparks"></div><div class="gfl1-snow"></div></div>`);
  await page.addStyleTag({ path: 'src/styles.css' });
  await page.evaluate(async () => {
    const animations = document.getAnimations();
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = 2000;
    }
    await Promise.all(animations.map((animation) => animation.ready));
  });

  const cdp = await page.context().newCDPSession(page);
  const layers = effects.flatMap((effect) => effect.layers);
  for (const [width, height, deviceScaleFactor, fits] of [
    [1920, 1080, 1, true],
    [1921, 1080, 1, false],
    [1280, 1081, 1, false],
    [1440, 840, 1.25, true],
    [1280, 720, 1.5, false],
    [1152, 660, 1.5, true],
    [1280, 720, 2, false],
    [860, 430, 2, true],
    [844, 390, 2, true],
    [390, 844, 2, true],
    [400, 844, 2, true],
    [400, 845, 2, false],
    [390, 844, 3, false],
    [3840, 2160, 1, false],
    [1280, 720, 1, true],
  ] as const) {
    const composite = fits && (!lowMemory || deviceScaleFactor <= 1);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    const positions = await page.evaluate(() =>
      document.getAnimations().map((animation) => {
        const end = (animation.effect as KeyframeEffect).getKeyframes().at(-1)!;
        return {
          time: animation.currentTime,
          travel:
            end.transform ??
            `${end.backgroundPositionX} ${end.backgroundPositionY}`,
        };
      }),
    );
    expect(positions, `${width}x${height} @${deviceScaleFactor}`).toEqual(
      expect.arrayContaining(
        layers.map(({ dx, dy }) => ({
          time: 2000,
          travel: composite ? `translate(${dx}px, ${dy}px)` : `${dx}px ${dy}px`,
        })),
      ),
    );
    if (composite) {
      for (const { effect, layers } of effects) {
        const pixels = await page.locator(`.gfl1-${effect}`).evaluate((node) =>
          ['::before', '::after'].reduce((sum, pseudo) => {
            const style = getComputedStyle(node, pseudo);
            return (
              sum +
              Math.ceil(parseFloat(style.width) * devicePixelRatio) *
                Math.ceil(parseFloat(style.height) * devicePixelRatio)
            );
          }, 0),
        );
        const budget = layers.reduce(
          (sum, { dx, dy }) =>
            sum + (1920 + Math.abs(dx)) * (1080 + Math.abs(dy)),
          0,
        );
        expect(pixels).toBeLessThanOrEqual(budget);
      }
    } else {
      const overscan = await page.evaluate(() =>
        document.getAnimations().map((animation) => {
          const effect = animation.effect as KeyframeEffect;
          const style = getComputedStyle(effect.target!, effect.pseudoElement);
          return style.inset;
        }),
      );
      expect(overscan).toEqual(layers.map(() => '0px'));
    }
  }
}

test('GFL1 keeps both effects in phase when the viewport crosses the layer limits', async ({
  page,
}) => {
  await checkLayerLimits(page, false);
});

test('GFL1 retains the 1x layer limit and drift phase on low-memory devices', async ({
  page,
}) => {
  await checkLayerLimits(page, true);
});
