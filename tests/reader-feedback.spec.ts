import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { emptyData } from '../src/model';
const boundaries = JSON.parse(
  readFileSync('src/battle-boundaries.json', 'utf8'),
) as { before: string; after: string }[];

async function prepare(page: Page) {
  await page.goto('/read/ba/ba-1?line=arrival');
  await page
    .getByRole('button', { name: 'Reader settings', exact: true })
    .click();
  await page
    .getByRole('slider', { name: 'Characters per second', exact: true })
    .fill('0');
  await page
    .getByRole('slider', { name: 'Dialogue size', exact: true })
    .fill('30');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
}

test('language shortcuts only select supported text and choice text follows reader size', async ({
  page,
}) => {
  await prepare(page);
  await page.keyboard.press('c');
  await expect(
    page.getByRole('combobox', { name: 'Reading language' }),
  ).toHaveValue('zh-CN');
  await page.keyboard.press('j');
  await expect(
    page.getByRole('combobox', { name: 'Reading language' }),
  ).toHaveValue('zh-CN');
  await page.keyboard.press('e');
  await expect(
    page.getByRole('combobox', { name: 'Reading language' }),
  ).toHaveValue('en');
  await page.getByRole('button', { name: 'Next passage', exact: true }).click();
  await page.getByRole('button', { name: 'Next passage', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Stay and listen', exact: true }),
  ).toHaveCSS('font-size', '30px');
  await page.setViewportSize({ width: 487, height: 661 });
  await expect(
    page.getByRole('button', { name: 'Stay and listen', exact: true }),
  ).toHaveCSS('font-size', '30px');
});

test('reader commands preserve copying and hide only the scene UI', async ({
  page,
}) => {
  await prepare(page);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.toast[role="status"]')).toContainText(
    'Checkpoint saved.',
  );
  await page.keyboard.press('Control+h');
  await expect(page.getByRole('dialog')).toContainText('History');
  const search = page.getByRole('searchbox', {
    name: 'Search episode history',
  });
  await search.fill('copied text');
  await search.selectText();
  await page.keyboard.press('Control+c');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(search).toHaveValue('copied text');
  await page.keyboard.press('Escape');
  await page.locator('.dialogue-window p').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.keyboard.press('Control+c');
  await expect(page.locator('.chapter-sidebar')).not.toBeVisible();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.keyboard.press('Control+c');
  await expect(page.locator('.chapter-sidebar')).toBeVisible();
  await page.keyboard.press('u');
  await expect(page.locator('.dialogue-window')).toBeHidden();
  await expect(page.locator('.reader-header')).toBeVisible();
  await expect(page.locator('.chapter-sidebar')).toBeVisible();
  await expect(page.locator('.reader-toolbar')).toBeVisible();
  await page.keyboard.press('u');
  await expect(page.locator('.dialogue-window')).toBeVisible();
  await page.getByRole('combobox', { name: 'Reading language' }).focus();
  await page.keyboard.press('F11');
  await expect(page.locator('.reader-page')).toHaveClass(/reader-maximized/);
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  await expect(
    page.getByRole('button', { name: 'Restore reader', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('F11');
  await expect(page.locator('.reader-header')).toBeVisible();
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog')).toContainText('Settings');
});

test('History includes optional unread text and replaces the transcript command', async ({
  page,
}) => {
  await prepare(page);
  await page.keyboard.press('Control+h');
  await expect(page.locator('.history-unread')).toHaveCount(0);
  await page
    .getByRole('checkbox', {
      name: 'Include unread passages and alternate branches',
    })
    .check();
  await expect(page.locator('.history-unread').first()).toContainText('Unread');
  await page
    .getByRole('searchbox', { name: 'Search episode history' })
    .fill('Take the light');
  await expect(page.locator('.history-unread')).toContainText('Take the light');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Find a command' })
    .fill('transcript');
  await expect(page.getByText('No matching commands.')).toBeVisible();
});

test('closed History skips prior and unread text and reopens on the current branch', async ({
  page,
}) => {
  await prepare(page);
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/line=signal/);
  await page.getByRole('button', { name: 'Bookmark passage' }).click();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/line=decision/);
  await page.keyboard.press('Control+h');
  await page.getByRole('checkbox', { name: /Include unread/ }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  // Player-name substitution runs on every localized passage. Count only
  // off-screen fixture lines so the test doesn't depend on render timings.
  const reads = await page.evaluateHandle(() => {
    const lines = new Set<string>();
    const replaceAll = String.prototype.replaceAll;
    String.prototype.replaceAll = function (...args) {
      const line = String(this);
      if (line.startsWith('Wait. Did you') || line.startsWith('Take the light'))
        lines.add(line);
      return Reflect.apply(replaceAll, this, args);
    };
    return lines;
  });
  await page.keyboard.press('u');
  await expect(page.locator('.reader-page')).toHaveClass(/hide-ui/);
  await page.keyboard.press('u');
  await expect(page.locator('.reader-page')).not.toHaveClass(/hide-ui/);
  expect(await reads.evaluate((lines) => [...lines])).toEqual([]);

  await page.keyboard.press('Control+h');
  const history = page.locator('.history-list');
  await expect(history.locator('button')).toHaveCount(3);
  await expect(
    history.locator('.history-unread').filter({ hasText: 'Take the light' }),
  ).toContainText('Unread');
  expect(await reads.evaluate((lines) => lines.size)).toBe(2);
  await page.getByRole('checkbox', { name: 'Bookmarks only' }).check();
  await page
    .getByRole('searchbox', { name: 'Search episode history' })
    .fill('mIrA');
  await expect(history.locator('button')).toHaveCount(1);
  await expect(history.locator('button')).toContainText('02');
  await expect(history.locator('.history-unread')).toHaveCount(0);
  await history.locator('button').click();
  await expect(page).toHaveURL(/line=signal/);
  await page.keyboard.press('Control+h');
  await page.getByRole('checkbox', { name: 'Bookmarks only' }).uncheck();
  await expect(history.locator('button')).toHaveCount(2);
  await expect(
    history.locator('.history-unread').filter({ hasText: 'A faint signal' }),
  ).toContainText('Alternate branch');
});

test('direct entry after a source battle boundary displays a notice', async ({
  page,
}) => {
  await page.goto(`/read/ba/${boundaries[0].after}`);
  await expect(page.locator('.battle-notice')).toContainText(
    'This story continues after the battle.',
  );
  const group = boundaries[0].before.replace('ba-jp-', '');
  const response = await page.request.get(
    `/private/ba-jp/${group}/chapter.json`,
  );
  const chapter = (await response.json()) as {
    nodes: { id: string; choices?: { id: string }[] }[];
  };
  const answers = Object.fromEntries(
    chapter.nodes
      .filter((node) => node.choices?.length)
      .map((node) => [node.id, node.choices![0].id]),
  );
  await page.goto(
    `/read/ba/${boundaries[0].before}?line=${group}%3Aend&choices=${encodeURIComponent(JSON.stringify(answers))}`,
  );
  await expect(page.locator('.battle-notice')).toContainText(
    'The next story continues after the battle.',
  );
});

test('notifications can be dismissed with Settings open by pointer or keyboard', async ({
  page,
}) => {
  // A completed startup sync would replace the notification under test.
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/read/ba/ba-1?line=arrival');
  const trigger = page.getByRole('button', { name: 'Reader settings' });
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const dismiss = page.getByRole('button', {
    name: 'Dismiss notification',
  });
  await trigger.waitFor();
  await page.keyboard.press('Control+s');
  await expect(page.locator('.toast')).toContainText('Checkpoint saved.');
  await trigger.click();
  await dismiss.click();
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(settings).toBeVisible();

  await settings.getByRole('tab', { name: 'Library' }).click();
  await settings.locator('input[type=file]').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"version":999}'),
  });
  await expect(dismiss).toBeVisible();
  const close = settings.getByRole('button', { name: 'Close', exact: true });
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dismiss).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await expect(
    settings.getByRole('tab', { name: 'Library', selected: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});
