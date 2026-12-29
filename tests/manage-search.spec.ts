import { expect, test } from '@playwright/test';
import pjskCatalog from '../src/downloads/pjsk-catalog.json' with { type: 'json' };
import { emptyData } from '../src/model';

test('download search resets paging and respects the game and display locale', async ({
  page,
}) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  data.preferences.catalogLocale = 'en';
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/downloads/installed?view=all&source=online');
  const input = page.getByRole('searchbox', { name: 'Search downloads' });
  const pages = page.getByRole('navigation', { name: 'Download pages' });
  const game = page.getByLabel('Download game');
  const rows = page.locator('.download-item');
  await input.fill('Project SEKAI');
  await expect(rows).toHaveCount(60);
  await pages.getByRole('button', { name: 'Next' }).click();
  await expect(pages).toContainText('2 /');
  await input.fill('ＰＪＳＫ × ひとりぼっち — 孤独 First Star');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('link')).toHaveText('Alone in the Rain');
  await game.selectOption('gfl1');
  await expect(page.getByText('No matching episodes')).toBeVisible();
  await game.selectOption('pjsk');
  await expect(rows).toHaveCount(1);
  await input.fill(' — × ');
  await expect(pages.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await expect(rows).toHaveCount(60);
});

test('installed downloads can be selected across pages, removed and restored together', async ({
  page,
}) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  for (const { episode } of pjskCatalog.slice(0, 105))
    data.installed[episode.id] = true;
  data.installed['gfl2-1'] = true;
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/downloads/installed');
  const game = page.getByLabel('Download game');
  await game.selectOption('pjsk');
  await page.getByRole('button', { name: 'Select all 105 downloads' }).click();
  await expect(page.getByText('105 selected')).toBeVisible();
  await game.selectOption('all');
  await page.getByLabel('Select all visible episodes').check();
  await expect(page.getByText('60 selected')).toBeVisible();
  const selectAll = page.getByRole('button', {
    name: 'Select all 106 downloads',
  });
  await selectAll.click();
  await expect(page.getByText('106 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Remove selected episodes' }).click();
  await expect(page.getByText('No stories installed')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(selectAll).toBeEnabled();
});
