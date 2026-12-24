import { expect, test, type Page } from '@playwright/test';
import manifest from '../desktop/package.json' with { type: 'json' };

const { version } = manifest;
const releases = 'https://github.com/kriss-spy/onlystory/releases';
const api = 'https://api.github.com/repos/kriss-spy/onlystory/releases';

async function openInstallation(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Library', exact: true }).click();
  const section = page.getByRole('region', { name: 'App installation' });
  await expect(section).toContainText('Onlystory ' + version);
  return {
    section,
    channel: section.getByRole('combobox', { name: 'Update channel' }),
    button: section.getByRole('button', { name: 'Check for updates' }),
    link: section.getByRole('link', { name: 'View release on GitHub' }),
  };
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('onlystory.v1'))
      localStorage.setItem(
        'onlystory.v1',
        JSON.stringify({
          version: 1,
          preferences: { autoSyncOnStartup: false },
        }),
      );
  });
});

test('desktop checks stable releases on request and can retry after failure', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: { platform: 'linux' },
    });
  });
  let checks = 0;
  await page.route(api + '/latest', async (route) => {
    checks++;
    if (checks === 1) return route.abort();
    return route.fulfill({
      json: {
        tag_name: checks === 2 ? 'v99.0.0' : 'v0.3.1',
        html_url: 'https://invalid.example/',
      },
    });
  });
  await page.goto('/games/ba', { waitUntil: 'domcontentloaded' });
  const { section, channel, button, link } = await openInstallation(page);
  await expect(channel).toHaveValue('stable');
  await expect(link).toHaveAttribute('href', releases);
  expect(checks).toEqual(0);
  await button.press('Enter');
  await expect(section).toContainText('Could not check for updates.');
  await button.click();
  await expect(section).toContainText('Onlystory 99.0.0 is available.');
  await expect(link).toHaveAttribute('href', releases + '/tag/v99.0.0');
  await expect(link).toHaveAttribute('target', '_blank');
  await button.click();
  await expect(section).toContainText('You’re up to date.');
  expect(checks).toEqual(3);
});

test('desktop remembers the prerelease channel and requires separate download and restart actions', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const updater = {
      kind: 'linux',
      async download(
        tag: string,
        channel: string,
        progress: (percent: number) => void,
      ) {
        sessionStorage.setItem('test-download', JSON.stringify([tag, channel]));
        progress(100);
      },
      cancel() {},
      async install() {
        sessionStorage.setItem('test-install', 'yes');
      },
    };
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: { platform: 'linux', updater },
    });
  });
  const checks: string[] = [];
  const tag = 'v99.0.0-pre.10';
  await page.route(
    (url) => url.href.startsWith(api),
    (route) => {
      const url = route.request().url();
      checks.push(url);
      if (url === api + '/latest')
        return route.fulfill({ json: { tag_name: 'v0.3.1' } });
      return route.fulfill({
        json: [
          { tag_name: 'v100.0.0', draft: true },
          { tag_name: 'v99.0.0-pre.9', prerelease: true },
          {
            tag_name: tag,
            prerelease: true,
            html_url: 'https://invalid.example/',
            assets: [
              {
                state: 'uploaded',
                name: 'Onlystory-99.0.0-pre.10-linux-x64.tar.gz',
              },
            ],
          },
          { tag_name: 'v0.3.1' },
        ],
      });
    },
  );

  await page.goto('/games/ba');
  const { channel, section, button, link } = await openInstallation(page);
  await channel.selectOption({ label: 'Stable + prereleases' });
  await page.reload();
  await openInstallation(page);
  await expect(channel).toHaveValue('prerelease');
  expect(checks).toEqual([]);
  await button.click();
  await expect(section).toContainText('Onlystory 99.0.0-pre.10 is available.');
  await expect(link).toHaveAttribute('href', releases + '/tag/' + tag);
  const download = section.getByRole('button', { name: 'Download update' });
  await expect(download).toBeEnabled();
  expect(
    await page.evaluate(() => sessionStorage.getItem('test-download')),
  ).toBeNull();

  await channel.selectOption('stable');
  await expect(section).not.toContainText('99.0.0-pre.10');
  await expect(download).toBeHidden();
  await expect(link).toHaveAttribute('href', releases);
  await button.click();
  await expect(section).toContainText('You’re up to date.');

  await channel.selectOption('prerelease');
  await button.click();
  await download.click();
  expect(checks).toEqual([
    api + '?per_page=100',
    api + '/latest',
    api + '?per_page=100',
  ]);
  const restart = section.getByRole('button', { name: 'Restart and update' });
  await expect(restart).toBeEnabled();
  expect(
    await page.evaluate(() => sessionStorage.getItem('test-download')),
  ).toBe(JSON.stringify([tag, 'prerelease']));
  const installed = () =>
    page.evaluate(() => sessionStorage.getItem('test-install'));
  expect(await installed()).toBeNull();
  await restart.click();
  await expect.poll(installed).toBe('yes');
});

test('desktop auto-checks on startup, prompts once with toast and header pill, and respects opt-out', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (
      window as Window & { __onlystoryAllowAutoUpdateCheck?: boolean }
    ).__onlystoryAllowAutoUpdateCheck = true;
    const updater = {
      kind: 'linux',
      async download() {},
      cancel() {},
      async install() {
        return true;
      },
    };
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: { platform: 'linux', updater },
    });
  });
  let checks = 0;
  await page.route(api + '/latest', async (route) => {
    checks++;
    return route.fulfill({
      json: {
        tag_name: 'v99.0.0',
        assets: [
          {
            state: 'uploaded',
            name: 'Onlystory-99.0.0-linux-x64.tar.gz',
          },
        ],
      },
    });
  });

  await page.goto('/games/ba', { waitUntil: 'domcontentloaded' });
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Onlystory 99.0.0 is available.');
  const pill = page.getByRole('button', {
    name: 'Onlystory 99.0.0 is available.',
  });
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('Update 99.0.0');
  expect(checks).toBe(1);

  // Clicking View update opens Settings -> Library -> App installation directly.
  await toast.getByRole('button', { name: 'View update' }).click();
  const section = page.getByRole('region', { name: 'App installation' });
  await expect(section).toContainText('Onlystory 99.0.0 is available.');
  await expect(
    section.getByRole('button', { name: 'Download update' }),
  ).toBeEnabled();

  // Reloading keeps the subtle header pill once re-checked, without re-popping the toast.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(pill).toBeVisible();
  await expect(toast).toBeHidden();
  expect(checks).toBe(2);

  // Disabling automatic checks persists across reloads and makes no GitHub request.
  await pill.click();
  const autoToggle = section.getByRole('checkbox', {
    name: 'Check for updates automatically',
  });
  await expect(autoToggle).toBeChecked();
  await autoToggle.uncheck();
  await expect(autoToggle).not.toBeChecked();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(500);
  expect(checks).toBe(2);
  await expect(pill).toBeHidden();
});
