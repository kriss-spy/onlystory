import { test, expect } from '@playwright/test';
import { episodeById } from '../src/fixtures';
import { emptyData, passageUrl, startSave } from '../src/model';

test('reader bookmark icon removes only the current passage within the same session', async ({
  page,
}) => {
  await page.goto('/read/gfl2/gfl2-event-3478101?line=A33001%3A6');
  const position = page.getByRole('slider', {
    name: 'Story position',
    exact: true,
  });
  for (const index of [0, 1, 2]) {
    await position.fill(String(index));
    await page
      .getByRole('button', { name: 'Bookmark passage', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Remove bookmark', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  }
  await position.fill('1');
  await page
    .getByRole('button', { name: 'Remove bookmark', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Bookmark passage', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  for (const index of [0, 2]) {
    await position.fill(String(index));
    await expect(
      page.getByRole('button', { name: 'Remove bookmark', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  }
  await page.goto('/bookmarks');
  await expect(page.locator('.bookmark-item')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('.bookmark-item')).toHaveCount(2);
});

test('removing one real story bookmark preserves the other passages after reload', async ({
  page,
}) => {
  await page.goto('/read/gfl2/gfl2-event-3478101?line=A33001%3A6');
  const position = page.getByRole('slider', {
    name: 'Story position',
    exact: true,
  });
  for (const index of [0, 1, 2]) {
    await position.fill(String(index));
    await page
      .getByRole('button', { name: 'Bookmark passage', exact: true })
      .click();
  }
  await page.goto('/bookmarks');
  const items = page.locator('.bookmark-item');
  await expect(items).toHaveCount(3);
  const removed = await items.nth(1).getByRole('link').getAttribute('href');
  const retained = await items
    .getByRole('link')
    .evaluateAll((links) =>
      links
        .map((link) => link.getAttribute('href'))
        .filter((href, index) => index !== 1),
    );
  await items
    .nth(1)
    .getByRole('button', { name: 'Remove bookmark', exact: true })
    .click();
  await expect(items).toHaveCount(2);
  await expect(page.locator(`.bookmark-item a[href="${removed}"]`)).toHaveCount(
    0,
  );
  expect(
    await items
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
  ).toEqual(retained);
  await page.reload();
  await expect(items).toHaveCount(2);
  await page.getByRole('link', { name: /2074年/ }).click();
  await page
    .getByRole('button', { name: 'Remove bookmark', exact: true })
    .click();
  await page.goto('/bookmarks');
  await expect(items).toHaveCount(1);
});

test('search keeps matching cards without reformatting every bookmark date', async ({
  page,
}) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const episode = episodeById('pjsk-1')!;
  data.bookmarks = Array.from({ length: 300 }, (_, i) => ({
    id: `saved-${i}`,
    episodeId: episode.id,
    label: `Saved line ${i}`,
    snapshot: startSave(episode),
    createdAt: new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString(),
  }));
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/bookmarks');
  const cards = page.locator('.bookmark-item');
  const search = page.getByRole('searchbox', { name: 'Search bookmarks' });
  await expect(cards).toHaveCount(data.bookmarks.length);
  await expect(cards.first()).toContainText('Saved line 299');

  // Count card work instead of relying on timing on shared CI machines.
  const formats = await page.evaluateHandle(
    (times) => {
      const dates = new Set(times);
      const original = Date.prototype.toLocaleDateString;
      let count = 0;
      Date.prototype.toLocaleDateString = function (...args) {
        if (dates.has(this.getTime())) count++;
        return original.apply(this, args);
      };
      return () => {
        Date.prototype.toLocaleDateString = original;
        return count;
      };
    },
    data.bookmarks.map(({ createdAt }) => Date.parse(createdAt)),
  );
  await search.pressSequentially('pRoJeCt');
  await expect(cards).toHaveCount(data.bookmarks.length);
  await search.fill('LAST TRAIN');
  await expect(cards).toHaveCount(data.bookmarks.length);
  await search.fill('line 257');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Saved line 257');
  expect(await formats.evaluate((count) => count())).toBe(0);
  await search.fill('not a match');
  await expect(page.getByText('No matching bookmarks')).toBeVisible();
  await search.clear();
  await expect(cards).toHaveCount(data.bookmarks.length);
});

test('a missing bookmark regains its branch link after catalog hydration and undo', async ({
  page,
}) => {
  const episode = { ...episodeById('ba-1')!, id: 'ba-discovered' };
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const snapshot = startSave(episode);
  snapshot.route = 'chronology';
  snapshot.frames.push({ node: 'listen', answers: { decision: 'listen' } });
  data.bookmarks.push({
    id: 'saved-choice',
    episodeId: episode.id,
    label: 'Stay and listen',
    snapshot,
    createdAt: snapshot.updatedAt,
  });
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/bookmarks');
  const card = page.locator('.bookmark-item');
  await expect(card).toContainText('Its bookmark is preserved.');
  // Leave the episode only in IndexedDB, so the first render still lacks it.
  await page.evaluate(async (episode) => {
    const path = '/src/downloads/user-catalog.ts';
    const { upsertUserCatalog, USER_CATALOG_STORAGE_KEY } = await import(path);
    await upsertUserCatalog({ episodes: [episode] });
    localStorage.removeItem(USER_CATALOG_STORAGE_KEY);
  }, episode);
  await page.reload();
  const link = card.getByRole('link');
  const href = passageUrl(
    episode,
    snapshot,
    new URLSearchParams({ route: snapshot.route }),
  );
  await expect(link).toHaveAttribute('href', href);
  await page.getByRole('searchbox').fill(episode.title);
  await expect(link).toContainText('Branch included');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page.getByLabel('App language', { exact: true }).selectOption('zh-CN');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(link).toContainText('包含分支');
  await card.getByRole('button', { name: '移除书签' }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(link).toHaveAttribute('href', href);
});
