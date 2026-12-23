import { expect, test, type Page } from '@playwright/test';
import { emptyData } from '../src/model';

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  data.preferences.theme = 'dark';
  data.preferences.games = {
    ba: { playerName: 'Sensei' },
    pjsk: { textLocale: 'ja' },
  };
  await page.addInitScript((data) => {
    if (!localStorage.getItem('onlystory.v1'))
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
  }, data);
});

async function search(page: Page, query: string) {
  await page.keyboard.press('Control+k');
  const input = page.getByRole('textbox', { name: 'Find a command' });
  await expect(input).toBeFocused();
  await input.fill(query);
  return input;
}

test('partial settings searches open the matching tab and restore focus', async ({
  page,
}) => {
  await page.goto('/games/ba');
  const trigger = page.getByRole('button', { name: 'Commands & shortcuts' });
  await trigger.focus();
  const input = await search(page, 'langua');
  await page.getByRole('button', { name: 'Settings · Language' }).click();
  await expect(
    page.getByRole('tab', { name: 'Language', selected: true }),
  ).toBeVisible();
  await expect(page.getByLabel('App language', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Control+,');
  await expect(
    page.getByRole('tab', { name: 'Reading', selected: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await search(page, 'music volume');
  await page.getByRole('button', { name: /Settings · Audio/ }).click();
  await expect(
    page.getByRole('slider', { name: 'Music volume' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await search(page, 'no such command');
  await input.press('Enter');
  await expect(page.getByText('No matching commands.')).toBeVisible();
});

test('closing Settings cannot steal focus from a newly opened palette', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/games/ba');
  await page.getByRole('button', { name: 'Commands & shortcuts' }).focus();
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  // Run the old dialog's deferred focus restoration after opening the palette.
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const input = page.getByRole('textbox', { name: 'Find a command' });
  await expect(input).toBeFocused();
  await page.clock.runFor(50);
  await expect(input).toBeFocused();
});

test('setting Light in the reader applies across games and preserves the current passage', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/read/ba/ba-1?line=arrival');
  const dialogue = page.locator('.dialogue-window');
  await expect(dialogue).toBeVisible();
  const passage = page.url();
  const input = await search(page, 'appear');
  await input.press('ArrowDown');
  const section = page.getByRole('button', { name: 'Settings · Appearance' });
  await expect(
    page.getByRole('button', { name: 'Set appearance to System' }),
  ).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(input).toBeFocused();
  await section.click();
  await expect(
    page.getByRole('tab', { name: 'Appearance', selected: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Appearance', exact: true }),
  ).toHaveValue('dark');
  await page.keyboard.press('Escape');
  await search(page, 'light');
  await input.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page).toHaveURL(passage);
  await page.reload();
  await expect(dialogue).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page).toHaveURL(passage);
  const preferences = await page.evaluate(
    () => JSON.parse(localStorage.getItem('onlystory.v1')!).preferences,
  );
  expect(preferences.theme).toBe('light');
  expect(preferences.games.ba).toEqual({ playerName: 'Sensei' });
  expect(preferences.games.pjsk).toEqual({ textLocale: 'ja' });
  await page.goto('/games/pjsk');
  await expect(page.getByLabel('Switch game')).toHaveValue('pjsk');
  await search(page, 'color mode');
  await expect(
    page.getByRole('button', {
      name: 'Set appearance to Light',
      pressed: true,
    }),
  ).toBeVisible();
});

test('global theme commands and localized settings searches respect app language', async ({
  page,
}) => {
  await page.goto('/bookmarks');
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
  const input = await search(page, 'system');
  await input.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  await search(page, 'langua');
  await page.getByRole('button', { name: 'App language · 中文' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  const localized = page.getByLabel('查找命令', { exact: true });
  await localized.fill('外观');
  await expect(
    page.getByRole('button', { name: '将外观设为跟随系统', pressed: true }),
  ).toBeVisible();
  await localized.fill('深色');
  await localized.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('quick language choices respect story availability and keep app and catalog independent', async ({
  page,
}) => {
  await page.goto('/read/ba/ba-1?line=arrival');
  const language = page.getByRole('combobox', { name: 'Reading language' });
  await expect(language).toHaveValue('en');
  const passage = page.url();
  const input = await search(page, 'text lang');
  await expect(
    page.getByRole('button', { name: 'Text language · 日本語' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Text language · 中文' }).click();
  await expect(language).toHaveValue('zh-CN');
  await search(page, 'catalog language japanese');
  await input.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveURL(passage);
  await page.reload();
  await expect(language).toHaveValue('zh-CN');
  const prefs = await page.evaluate(
    () => JSON.parse(localStorage.getItem('onlystory.v1')!).preferences,
  );
  expect(prefs.games.ba).toMatchObject({
    textLocale: 'zh-CN',
    catalogLocale: 'ja',
  });
  expect(prefs.textLocale).toBe('en');
  expect(prefs.catalogLocale).toBe('original');
  await search(page, 'color mode');
  await page.getByRole('button', { name: 'Set appearance to Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
