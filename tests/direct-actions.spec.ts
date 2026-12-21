import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript((data) => {
    if (!localStorage.getItem('onlystory.v1'))
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
  }, data);
});

test('launch remembers the active catalog and downloads groups media controls', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/games\//);
  await page.getByLabel('Switch game').selectOption('ba');
  await expect(page).toHaveURL(/\/games\/ba$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/games\/ba$/);
  await page.getByRole('link', { name: 'Downloads', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Queue' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.getByRole('link', { name: 'Installed', exact: true }).click();
  await expect(page.getByText('No stories installed')).toBeVisible();
  await page.getByRole('link', { name: 'Storage', exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Live story discovery' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toContainText(
    'Live story discovery',
  );
  await expect(page.getByRole('dialog')).not.toContainText(
    'Manage episode downloads',
  );
});

test('one-click downloads and contextual read marks preserve passages and support Undo', async ({
  page,
}) => {
  await page.goto('/games/gfl2?examples=1');
  const card = page.locator('.event-row').first();
  await card.locator('a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark read' }).click();
  await expect(card).toContainText('3 read');
  await page.reload();
  await expect(card).toContainText('3 read');
  expect(
    await page.evaluate(() =>
      Object.keys(JSON.parse(localStorage.getItem('onlystory.v1')!).saves),
    ),
  ).toEqual([]);
  await card.locator('.actions-trigger').press('Enter');
  await page.keyboard.press('End');
  await expect(
    page.getByRole('menuitem', { name: 'Mark unread' }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card.locator('.actions-trigger')).toBeFocused();
  await card.locator('a').click();
  const story = page.locator('.story-card').first();
  await story.locator('.direct-download').click();
  await expect(story.locator('.downloaded-mark')).toBeVisible();
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await card.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Download remaining' }).click();
  await expect(card.locator('.downloaded-mark')).toHaveText('Downloaded');
  await card.locator('.actions-trigger').click();
  await page.getByRole('menuitem', { name: 'Remove downloaded media' }).click();
  await expect(card.locator('.direct-download')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(card.locator('.downloaded-mark')).toHaveText('Downloaded');
  await expect(card).toContainText('3 read');
  await page.getByRole('link', { name: 'Downloads', exact: true }).click();
  await expect(page.locator('.download-queue li')).toHaveCount(3);
  await page.getByRole('link', { name: 'Installed', exact: true }).click();
  await expect(page.locator('.download-item')).toHaveCount(3);
});

test('Download & Read keeps the selected story and leaves the queue accessible', async ({
  page,
}) => {
  await page.route('**/onlystory-local-library.json', (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route('https://storage.sekai.best/**', () => {});
  const event = '/games/pjsk/events/pjsk-cn-idol-main';
  await page.goto(event);
  await page.locator('.story-card-link').first().click();
  await page.getByRole('button', { name: 'Download & Read' }).click();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.getByRole('link', { name: 'Back to stories' }).click();
  await expect(page).toHaveURL(new RegExp(event + '$'));
  await expect(
    page.locator('.story-card .transfer-action').first(),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Downloads', exact: true }).click();
  await page
    .getByRole('button', { name: 'Cancel download', exact: true })
    .click();
  await expect(page.locator('.download-queue')).toContainText('Canceled');
});

test('card, list and table actions fit a narrow window in dark mode', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/games/pjsk');
  for (const layout of ['grid', 'list', 'table']) {
    await page.getByLabel('Collection layout').selectOption(layout);
    const row = page.locator('.event-row').first();
    await expect(row.locator('.direct-download')).toBeVisible();
    await row.locator('.actions-trigger').click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    for (const selector of [
      '.app-header',
      '.catalog-scroll',
      '.catalog-content',
    ]) {
      expect(
        await page
          .locator(selector)
          .evaluate((node) => node.scrollWidth - node.clientWidth),
        selector,
      ).toBeLessThanOrEqual(1);
    }
  }
});

test('a transfer finishing under a pressed cancel button cannot remove the new installation', async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/demo/voice.wav', async (route) => {
    await pending;
    await route.continue();
  });
  await page.goto('/manage?examples=1&game=gfl2');
  const row = page.locator('.download-item').first();
  await row.getByRole('button', { name: /^Download / }).click();
  const cancel = row.getByRole('button', { name: /^Cancel download/ });
  await cancel.hover();
  await page.mouse.down();
  release();
  await expect(
    row.getByRole('button', { name: /^Remove download/ }),
  ).toBeVisible();
  await page.mouse.up();
  await expect(row).toContainText('On this device');
});

test('Download & Read opens the selected story after its media is ready', async ({
  page,
}) => {
  await page.goto('/games/gfl2/events/gfl2-night-platform?examples=1');
  await page.locator('[data-story-id="gfl2-2"] .story-card-link').click();
  await page.getByRole('button', { name: 'Download & Read' }).click();
  await expect(page.locator('.reader-header')).toContainText(
    'A signal after midnight',
  );
  await page
    .getByRole('link', { name: 'Back to stories', exact: true })
    .click();
  await expect(
    page.locator('[data-story-id="gfl2-2"] .downloaded-mark'),
  ).toBeVisible();
});

test('a changed PJSK asset explains the failure on the story row without installing', async ({
  page,
}) => {
  await page.route('https://storage.sekai.best/**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: 'changed',
    }),
  );
  await page.goto('/games/pjsk/events/pjsk-cn-school_refusal-main');
  // A retry after a recipe refresh must not read the old development URL.
  await page.evaluate(async () => {
    const cache = await caches.open('onlystory.pjsk-recipes.v1');
    await cache.put(
      '/src/downloads/pjsk-recipes/pjsk-cn-unit-60000.json.gz',
      new Response('old instructions'),
    );
  });
  const row = page.locator('[data-story-id="pjsk-cn-unit-60000"]');
  await row.locator('.direct-download').click();
  await expect(row.locator('.download-error')).toHaveText(
    'Source file changed',
  );
  await expect(row.locator('.download-error')).toHaveAttribute(
    'title',
    /checksum/,
  );
  await expect(row.locator('.direct-download')).toContainText('Retry');
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('onlystory.v1')!).installed[
          'pjsk-cn-unit-60000'
        ],
    ),
  ).toBeFalsy();
});
