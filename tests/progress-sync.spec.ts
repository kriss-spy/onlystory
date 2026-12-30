import { expect, test, type Page } from '@playwright/test';
import { emptyData } from '../src/model';

const reader = '/read/gfl2/gfl2-1?line=arrival';

test.beforeEach(async ({ context }) => {
  const data = emptyData();
  Object.assign(data.preferences, { autoSyncOnStartup: false, textSpeed: 0 });
  await context.addInitScript((data) => {
    if (!localStorage.getItem('onlystory.v1'))
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
  }, data);
});

// Even identical writes cost a full serialization and don't fire storage events.
async function countWrites(page: Page) {
  const counter = await page.evaluateHandle(() => {
    const stats = { writes: 0 };
    const put = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'onlystory.v1') stats.writes++;
      put.call(this, key, value);
    };
    return stats;
  });
  return () => counter.evaluate((stats) => stats.writes);
}

test('only the tab editing a bookmark writes progress, in either direction', async ({
  page,
  context,
}) => {
  await page.goto(reader);
  const add = page.getByRole('button', { name: 'Bookmark passage' });
  await expect(add).toBeVisible();
  const list = await context.newPage();
  await list.goto('/bookmarks');
  await expect(list.getByText('Nothing bookmarked yet')).toBeVisible();
  const readerWrites = await countWrites(page);
  const listWrites = await countWrites(list);

  await add.click();
  await list.getByRole('button', { name: 'Remove bookmark' }).click();
  await expect(add).toBeVisible();
  expect(await listWrites()).toBe(1);
  expect(await readerWrites()).toBe(1);
  await list.reload();
  await expect(list.getByText('Nothing bookmarked yet')).toBeVisible();
});

test('stale and unreadable progress cannot roll back a local edit', async ({
  page,
}) => {
  await page.goto(reader);
  const add = page.getByRole('button', { name: 'Bookmark passage' });
  await expect(add).toBeVisible();
  const stale = await page.evaluate(() => localStorage.getItem('onlystory.v1'));
  await add.click();
  await expect(
    page.getByRole('button', { name: 'Remove bookmark' }),
  ).toBeVisible();

  await page.evaluate((stale) => {
    const key = 'onlystory.v1';
    const deliver = (newValue: string | null) =>
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          newValue,
          storageArea: localStorage,
        }),
      );
    deliver(stale);
    localStorage.setItem(key, '{broken');
    deliver('{broken');
  }, stale);
  await expect(
    page.getByText(/Another tab wrote unreadable progress/),
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('onlystory.v1'))).toBe(
    '{broken',
  );
  await page.getByRole('button', { name: 'Remove bookmark' }).click();
  await expect(add).toBeVisible();
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('onlystory.v1')!).bookmarks,
    ),
  ).toEqual([]);
});

test('a local edit batched with incoming progress keeps the latest save and preferences', async ({
  page,
}) => {
  await page.goto(reader);
  const add = page.getByRole('button', { name: 'Bookmark passage' });
  await expect(add).toBeVisible();
  // Deliver both updates and click before React can commit the remote state.
  await add.evaluate((button: HTMLButtonElement) => {
    const key = 'onlystory.v1';
    const data = JSON.parse(localStorage.getItem(key)!);
    for (const playerName of ['First', 'Latest']) {
      data.preferences.playerName = playerName;
      // The same episode and updatedAt can still carry a different snapshot.
      data.saves['gfl2-1'].videoTime++;
      const newValue = JSON.stringify(data);
      localStorage.setItem(key, newValue);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          newValue,
          storageArea: localStorage,
        }),
      );
    }
    button.click();
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const data = JSON.parse(localStorage.getItem('onlystory.v1')!);
        return [
          data.preferences.playerName,
          data.bookmarks.length,
          data.saves['gfl2-1'].videoTime,
        ];
      }),
    )
    .toEqual(['Latest', 1, 2]);
});
