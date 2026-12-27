import { expect, test, type Page } from '@playwright/test';
import { episodeById } from '../src/fixtures';
import { emptyData } from '../src/model';

// Headless Chromium on Linux CI can fail to start a separate WebGL process.
if (process.env.CI && process.platform === 'linux')
  test.use({ launchOptions: { args: ['--in-process-gpu'] } });

const line = (page: Page) => page.locator('.dialogue-window p');
const visibleChars = (page: Page) =>
  line(page)
    .locator(':scope > span')
    .evaluateAll((spans) =>
      spans
        .filter((span) => getComputedStyle(span).opacity === '1')
        .map((span) => span.textContent)
        .join(''),
    );

async function openReader(page: Page, game: 'gfl2' | 'ba' = 'gfl2') {
  const data = emptyData();
  Object.assign(data.preferences, {
    autoSyncOnStartup: false,
    playerName: 'M',
    textSpeed: 10,
    autoDelay: 1,
    voiceVolume: 0,
    musicVolume: 0,
    reducedMotion: true,
  });
  const episode = structuredClone(episodeById(`${game}-1`)!);
  episode.id = `${game}-typewriter`;
  episode.collectionId = 'typewriter';
  const opening = episode.nodes[0];
  opening.text = { en: 'A😀{}!', 'zh-CN': '乙{}！' };
  opening.scene.textPauses = [{ offset: 1, delay: 500 }];
  opening.scene.textPausesLocales = {
    en: [
      { offset: 1, delay: 200 },
      { offset: 1, delay: 100 },
    ],
  };
  if (game === 'ba') {
    // Make the opening a replayable CG scene with only a bundled demo asset.
    episode.renderer = {
      id: 'ba-scene',
      payload: {
        steps: episode.nodes.map(({ id }, row) => ({
          id,
          rows: [{ row, ScriptKr: '', TextJp: '', Sound: '', BGName: 1 }],
        })),
        assets: {
          backgrounds: { 1: { name: 'BG_CS_Test', url: '/demo/platform.svg' } },
          characters: {},
          music: {},
          sounds: {},
          effects: {},
          emotions: {},
          transitions: {},
        },
      },
    };
  }
  await page.addInitScript(
    ({ data, episode }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          episodes: [episode],
          recipes: {},
          covers: {},
          syncState: {},
        }),
      );
    },
    { data, episode },
  );
  await page.clock.install();
  const pauseClock = () => page.clock.pauseAt(new Date(Date.now() + 1000));
  if (game === 'gfl2') await pauseClock();
  await page.goto(`/read/${game}/${episode.id}?line=arrival`);
  if (game === 'ba') {
    // Let the lazy renderer initialize before timing same-passage replay.
    await expect(page.getByTestId('ba-scene')).toHaveAttribute(
      'aria-busy',
      'false',
      { timeout: 30000 },
    );
    await pauseClock();
  }
  await expect(line(page)).toHaveText('A😀M!');
}

test('localized pauses, panel resume and auto delay use the displayed character', async ({
  page,
}) => {
  await openReader(page);
  await expect(line(page)).toHaveAttribute('aria-live', 'polite');
  await expect(line(page)).toHaveAttribute('aria-atomic', 'true');
  await expect(line(page)).toMatchAriaSnapshot('- paragraph: A😀M!');
  await page.clock.runFor(499);
  expect(await visibleChars(page)).toBe('A');
  await page.clock.runFor(1);
  expect(await visibleChars(page)).toBe('A😀');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.clock.runFor(2000);
  expect(await visibleChars(page)).toBe('A😀');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await page.clock.runFor(199);
  expect(await visibleChars(page)).toBe('A😀M');
  await page.clock.runFor(1);
  await expect(
    page.getByRole('button', { name: 'Next passage', exact: true }),
  ).toBeVisible();
  expect(await visibleChars(page)).toBe('A😀M!');
  await page.clock.runFor(999);
  await expect(page).toHaveURL(/line=arrival/);
  await page.clock.runFor(1);
  await expect(page).toHaveURL(/line=signal/);
  expect(await visibleChars(page)).toBe('');
});

test('name and language changes restart the line and a manual reveal cancels its timer', async ({
  page,
}) => {
  await openReader(page);
  await page.clock.runFor(100);
  await page
    .getByRole('button', { name: 'Reader settings', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page.getByLabel('Player name', { exact: true }).fill('Ren');
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(line(page)).toHaveText('A😀Ren!');
  expect(await visibleChars(page)).toBe('');
  await page.clock.runFor(100);
  expect(await visibleChars(page)).toBe('A');
  await page.keyboard.press('c');
  await expect(line(page)).toHaveText('乙Ren！');
  expect(await visibleChars(page)).toBe('');
  await page.clock.runFor(699);
  expect(await visibleChars(page)).toBe('乙');
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/line=arrival/);
  expect(await visibleChars(page)).toBe('乙Ren！');
  await page.clock.runFor(1000);
  expect(await visibleChars(page)).toBe('乙Ren！');
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/line=signal/);
  // Navigation can replace the URL before React mounts the new line's timer.
  await expect(line(page)).toHaveText('等一下。你听到了吗？这里还有人。');
  await page.clock.runFor(99);
  expect(await visibleChars(page)).toBe('');
  await page.clock.runFor(1);
  expect(await visibleChars(page)).toBe('等');
  await page.keyboard.press('ArrowLeft');
  await expect(page).toHaveURL(/line=arrival/);
  await expect(line(page)).toHaveText('乙Ren！');
  expect(await visibleChars(page)).toBe('');
});

test('two consecutive right arrows reveal then advance even without a clock tick', async ({
  page,
}) => {
  await openReader(page);
  await page.clock.runFor(100);
  expect(await visibleChars(page)).toBe('A');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/line=signal/);
  await expect(line(page)).toHaveText(
    'Wait. Did you hear that? Someone is still here.',
  );
  expect(await visibleChars(page)).toBe('');
});

test('stopping fast-forward keeps the current line fully revealed', async ({
  page,
}) => {
  await openReader(page);
  await page.getByRole('button', { name: 'Fast-forward', exact: true }).click();
  await page.clock.runFor(300);
  await expect(page).toHaveURL(/line=signal/);
  await page
    .getByRole('button', { name: 'Stop fast-forward', exact: true })
    .click();
  await page.clock.runFor(500);
  await expect(page).toHaveURL(/line=signal/);
  expect(await visibleChars(page)).toBe(await line(page).textContent());
});

test('selection survives typing and settings resume at the new speed', async ({
  page,
}) => {
  await openReader(page);
  await page.clock.runFor(100);
  await line(page).locator('span').first().selectText();
  await page.clock.runFor(400);
  expect(await visibleChars(page)).toBe('A😀');
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    'A',
  );
  await page
    .getByRole('button', { name: 'Reader settings', exact: true })
    .click();
  await page.getByRole('combobox', { name: 'Layout' }).selectOption('text');
  const speed = page.getByRole('slider', {
    name: 'Characters per second',
    exact: true,
  });
  await speed.fill('0');
  expect(await visibleChars(page)).toBe('A😀M!');
  await speed.fill('5');
  await page.clock.runFor(1000);
  expect(await visibleChars(page)).toBe('A😀');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.clock.runFor(199);
  expect(await visibleChars(page)).toBe('A😀');
  await page.clock.runFor(1);
  expect(await visibleChars(page)).toBe('A😀M');
  await page.getByRole('button', { name: 'Reveal text', exact: true }).click();
  expect(await visibleChars(page)).toBe('A😀M!');
});

test('extra inline markup cannot change the reveal clock or hide earlier text', async ({
  page,
}) => {
  await openReader(page);
  await page.clock.runFor(100);
  // Simulate an extension annotating a character while the timer is paused.
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await line(page)
    .locator('span')
    .first()
    .evaluate((first) => {
      const annotation = document.createElement('span');
      annotation.append(...first.childNodes);
      first.append(annotation);
    });
  await page.keyboard.press('Escape');
  await expect(line(page).locator('span > span')).toHaveCSS('opacity', '1');
  await page.clock.runFor(600);
  await expect(
    page.getByRole('button', { name: 'Next passage', exact: true }),
  ).toBeVisible();
  expect(await visibleChars(page)).toBe('A😀M!');
});

test('hiding the UI allows typing to finish but cancels auto advancement', async ({
  page,
}) => {
  await openReader(page);
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Pause auto reading', exact: true }),
  ).toBeVisible();
  await page.clock.runFor(100);
  await page.keyboard.press('u');
  await expect(line(page)).toBeHidden();
  await page.clock.runFor(2000);
  await page.keyboard.press('ArrowRight');
  await expect(line(page)).toBeVisible();
  expect(await visibleChars(page)).toBe('A😀M!');
  await page.clock.runFor(1000);
  await expect(page).toHaveURL(/line=arrival/);
});

test('unmounting a partial line cancels its timer before returning to the passage', async ({
  page,
}) => {
  await openReader(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.runFor(500);
  const changeFixture = (expired: boolean) =>
    page.evaluate((expired) => {
      const url = new URL(location.href);
      if (expired) url.searchParams.set('fixture', 'expired');
      else url.searchParams.delete('fixture');
      history.pushState(null, '', url);
      dispatchEvent(new PopStateEvent('popstate'));
    }, expired);
  await changeFixture(true);
  await expect(line(page)).toHaveCount(0);
  await page.clock.runFor(150);
  await changeFixture(false);
  await expect(line(page)).toBeVisible();
  await page.clock.runFor(100);
  expect(await visibleChars(page)).toBe('A');
  expect(errors).toEqual([]);
});

test('replaying the current CG cancels pending auto and starts a fresh reveal', async ({
  page,
}) => {
  await openReader(page, 'ba');
  await expect(line(page)).toBeVisible();
  await page.clock.runFor(700);
  await expect(
    page.getByRole('button', { name: 'Next passage', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Pause auto reading', exact: true }),
  ).toBeVisible();
  await page.clock.runFor(900);
  const replay = page.getByRole('button', {
    name: /^Replay CG scene at passage 1$/,
  });
  await replay.click();
  await expect(line(page)).toBeVisible();
  expect(await visibleChars(page)).toBe('');
  await page.clock.runFor(100);
  expect(await visibleChars(page)).toBe('A');
  await replay.click();
  await page.clock.runFor(499);
  expect(await visibleChars(page)).toBe('A');
  await page.clock.runFor(201);
  await expect(
    page.getByRole('button', { name: 'Next passage', exact: true }),
  ).toBeVisible();
  expect(await visibleChars(page)).toBe('A😀M!');
  await page.clock.runFor(1000);
  await expect(page).toHaveURL(/line=arrival/);
});
