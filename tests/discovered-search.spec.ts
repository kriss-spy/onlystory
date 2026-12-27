import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript((data) => {
    const story = {
      game: 'pjsk',
      collectionId: 'spring',
      story: 'Spring Festival',
      category: 'Event',
      origin: 'game',
      description: 'Not searchable',
      nodes: [],
      assets: [],
      capabilities: [],
      textLocales: ['ja'],
    };
    const episodes = [
      {
        ...story,
        id: 'opening',
        order: 1,
        title: 'プロローグ',
        titleAliases: ['Café'],
        dynamicSource: {
          kind: 'pjsk-live',
          diagnostics: [{ message: 'Note' }],
        },
      },
      {
        ...story,
        id: 'closing',
        order: 2,
        title: '終章',
        titleLocales: { en: 'Finale' },
      },
      {
        ...story,
        id: 'winter',
        order: 1,
        collectionId: 'winter',
        story: 'Winter Festival',
        title: 'Finale',
      },
    ];
    localStorage.setItem('onlystory.v1', JSON.stringify(data));
    localStorage.setItem(
      'onlystory.user-catalog.v1',
      JSON.stringify({
        version: 1,
        episodes,
        recipes: {},
        covers: {},
        syncState: {},
      }),
    );
  }, data);
  await page.goto('/downloads/storage');
});

test('discovered search matches across stories and refreshes filtered groups after removal', async ({
  page,
}) => {
  const input = page.getByRole('searchbox', {
    name: 'Search discovered stories',
  });
  const rows = page.locator('.discovered-item');
  const all = page.getByRole('button', {
    name: 'Remove all discovered stories',
  });
  await expect(rows).toHaveCount(2);
  await expect(all).toBeVisible();
  await input.fill('not searchable');
  await expect(
    page.getByText('No matching events', { exact: true }),
  ).toBeVisible();
  await input.fill('ＣＡＦＥ, finale');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('2 stories · 1 compatibility notes');
  await expect(rows.getByRole('link')).toHaveAttribute(
    'href',
    '/games/pjsk/events/spring',
  );
  await expect(all).toHaveCount(0);

  const remove = page.getByRole('button', {
    name: 'Remove discovered Spring Festival',
  });
  const dialog = page.getByRole('dialog', { name: 'Spring Festival' });
  await remove.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  await remove.click();
  await dialog.getByRole('button', { name: 'Remove stories' }).click();
  await expect(dialog).toBeHidden();
  await expect(rows).toHaveCount(0);
  await expect(input).toHaveValue('ＣＡＦＥ, finale');
  await input.clear();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Winter Festival');
  await expect(all).toBeVisible();
});

test('discovered search keeps composition and updates translated rows under an active query', async ({
  page,
}) => {
  const input = page.getByRole('searchbox', {
    name: 'Search discovered stories',
  });
  const cdp = await page.context().newCDPSession(page);
  await input.focus();
  for (const text of ['p', 'ぷろ', 'プロ']) {
    await cdp.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    await expect(input).toHaveValue(text);
    await expect(input).toBeFocused();
  }
  await cdp.send('Input.insertText', { text: 'プロローグ' });
  await cdp.detach();
  await expect(input).toHaveValue('プロローグ');
  const rows = page.locator('.discovered-item');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Spring Festival');

  // Let the browser deliver the storage event without starting another app.
  const otherTab = await page.context().newPage();
  await otherTab.route('/locale-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await otherTab.goto('/locale-test');
  await otherTab.evaluate(() => {
    const key = 'onlystory.v1';
    const data = JSON.parse(localStorage.getItem(key)!);
    data.preferences.uiLocale = 'ja';
    localStorage.setItem(key, JSON.stringify(data));
  });
  await otherTab.close();
  await expect(
    page.getByRole('searchbox', { name: '検出したストーリーを検索' }),
  ).toHaveValue('プロローグ');
  await expect(rows).toContainText('2 話');
  await expect(rows.getByRole('button')).toHaveAccessibleName(
    '検出された Spring Festival を削除',
  );
});
