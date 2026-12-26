import { expect, test, type Page } from '@playwright/test';

async function loadScene(page: Page, background?: string) {
  await page.route('/pjsk-idle.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div id="stage" style="width:320px;height:180px"></div>',
    }),
  );
  await page.goto('/pjsk-idle.html');
  await page.evaluate(async (url) => {
    const module = '/src/playback/pjsk/runtime.ts';
    const { PjskPlayer } = await import(module);
    const room = {
      background: 'room',
      characters: {},
      curtain: { color: 'black', alpha: 0 },
      ambient: 'normal',
      music: '',
      musicVolume: 1,
    };
    const wipe = {
      ...room,
      camera: { x: 80, y: 0, zoom: 1.25 },
      curtain: { color: 'white', alpha: 0.25, wipe: 'right' },
    };
    const rain = { ...room, scenarioEffects: ['rain_07'] };
    const program = {
      sourceCommands: 1,
      media: {
        models: {},
        music: {},
        sounds: {},
        backgrounds: {
          room:
            url ??
            'data:image/svg+xml,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="teal"/><circle cx="640" cy="360" r="180" fill="orange"/></svg>',
              ),
        },
      },
      steps: [room, wipe, rain].map((state, index) => ({
        index,
        before: room,
        after: state,
        commands: [
          {
            index,
            state,
            duration: 0.3,
            effects: [{ EffectType: 5, Duration: 0.45 }],
          },
        ],
      })),
    };
    const player = new PjskPlayer(
      document.querySelector('#stage'),
      program,
      document.createElement('div'),
      console.error,
      () => {},
    );
    const probe = Object.assign(window, { player, renders: 0 });
    player.app.renderer.on('postrender', () => probe.renders++);
    await player.show(0, true, false);
  }, background);
}

async function settledFrame(page: Page) {
  await page.waitForFunction(() => !(window as any).player.app.ticker.started);
  const renders = await page.evaluate(() => (window as any).renders);
  const frame = await page.locator('canvas').screenshot();
  expect(await page.evaluate(() => (window as any).renders)).toBe(renders);
  return frame;
}

test('static PJSK frames survive transitions, rain, seeks and resize', async ({
  page,
}) => {
  await loadScene(page);
  const room = await settledFrame(page);
  // Play a camera move, wipe and shake, then compare with a direct seek.
  await page.evaluate(() => (window as any).player.show(1, false, false));
  const wipe = await settledFrame(page);
  expect(wipe.equals(room)).toBe(false);
  const final = await page.evaluate(() => {
    const { scene, curtain, actors } = (window as any).player;
    return {
      x: scene.x,
      zoom: scene.scale.x,
      coverage: curtain.scale.x,
      pivot: actors.pivot.x,
    };
  });
  expect(final).toEqual({
    x: 720,
    zoom: 1.25,
    coverage: 0.25,
    pivot: 0,
  });
  await page.evaluate(() => (window as any).player.show(2, true, true));
  const count = await page.evaluate(() => (window as any).renders);
  await page.waitForFunction((n) => (window as any).renders >= n + 3, count);
  const canvas = page.locator('canvas');
  const rain = await canvas.screenshot();
  expect(rain.equals(await canvas.screenshot())).toBe(false);
  await page.evaluate(() => (window as any).player.show(1, true, true));
  expect((await settledFrame(page)).equals(wipe)).toBe(true);
  await page.evaluate(() => (window as any).player.show(0, true, true));
  expect((await settledFrame(page)).equals(room)).toBe(true);
  for (const width of [480, 320]) {
    await page.locator('#stage').evaluate((el, w) => {
      el.style.width = w + 'px';
    }, width);
    await expect(page.locator('canvas')).toHaveAttribute(
      'width',
      String(width * 2),
    );
    const resized = await settledFrame(page);
    expect(resized.equals(room)).toBe(width === 320);
  }
  await page.evaluate(() => (window as any).player.dispose());
});

test('static PJSK repaints after context restoration and tab return', async ({
  page,
}) => {
  await loadScene(page);
  const room = await settledFrame(page);
  const count = await page.evaluate(() => {
    const { player, renders } = window as any;
    player.app.renderer.gl.getExtension('WEBGL_lose_context').loseContext();
    return renders;
  });
  await page.waitForFunction((n) => (window as any).renders > n, count);
  expect((await settledFrame(page)).equals(room)).toBe(true);
  const restored = await page.evaluate(() => (window as any).renders);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await page.waitForFunction((n) => (window as any).renders > n, restored);
  expect((await settledFrame(page)).equals(room)).toBe(true);
  await page.evaluate(() => (window as any).player.dispose());
});

test('failed PJSK assets leave the loading frame idle', async ({ page }) => {
  await page.route('**/missing.png', (route) => route.fulfill({ status: 404 }));
  await expect(loadScene(page, '/missing.png')).rejects.toThrow(
    'Scene asset unavailable: missing.png',
  );
  await settledFrame(page);
  await page.evaluate(() => (window as any).player.dispose());
});
