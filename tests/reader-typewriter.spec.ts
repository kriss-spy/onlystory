import { expect, test, type Page } from '@playwright/test';
import { episodeById } from '../src/fixtures';
import { emptyData } from '../src/model';

const line = (page: Page) => page.locator('.dialogue-window p');
const visibleChars = (page: Page) =>
  line(page)
    .locator('span')
    .evaluateAll((spans) =>
      spans
        .filter((span) => getComputedStyle(span).opacity === '1')
        .map((span) => span.textContent)
        .join(''),
    );

test.beforeEach(async ({ page }) => {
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
  const episode = structuredClone(episodeById('gfl2-1')!);
  episode.id = 'gfl2-typewriter';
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
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.goto('/read/gfl2/gfl2-typewriter?line=arrival');
  await expect(line(page)).toHaveText('A😀M!');
});

test('localized pauses, panel resume and auto delay use the displayed character', async ({
  page,
}) => {
  await expect(line(page)).toHaveAttribute('aria-live', 'polite');
  await expect(line(page)).toHaveAttribute('aria-atomic', 'true');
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
  await page.clock.runFor(100);
  expect(await visibleChars(page)).toBe('等');
  await page.keyboard.press('ArrowLeft');
  await expect(page).toHaveURL(/line=arrival/);
  expect(await visibleChars(page)).toBe('');
});

test('stopping fast-forward keeps the current line fully revealed', async ({
  page,
}) => {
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
  await page
    .getByRole('slider', { name: 'Characters per second', exact: true })
    .fill('5');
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
