import { expect, test } from '@playwright/test';
import manifest from '../desktop/package.json' with { type: 'json' };

const { version } = manifest;

test('desktop checks GitHub on request and can retry after failure', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: { platform: 'linux' },
    });
  });
  let checks = 0;
  await page.route(
    'https://api.github.com/repos/kriss-spy/onlystory/releases/latest',
    async (route) => {
      checks++;
      if (checks === 1) return route.abort();
      return route.fulfill({
        json: {
          tag_name: checks === 2 ? 'v99.0.0' : 'v0.3.1',
          html_url: 'https://invalid.example/',
        },
      });
    },
  );
  await page.goto('/games/ba', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Library', exact: true }).click();
  const section = page.getByRole('region', { name: 'App installation' });
  await expect(section).toContainText('Onlystory ' + version);
  const button = section.getByRole('button', { name: 'Check for updates' });
  expect(checks).toEqual(0);
  await button.press('Enter');
  await expect(section).toContainText('Could not check for updates.');
  await button.click();
  await expect(section).toContainText('Onlystory 99.0.0 is available.');
  const link = section.getByRole('link', { name: 'View release on GitHub' });
  await expect(link).toHaveAttribute(
    'href',
    'https://github.com/kriss-spy/onlystory/releases/latest',
  );
  await expect(link).toHaveAttribute('target', '_blank');
  await button.click();
  await expect(section).toContainText('You’re up to date.');
  expect(checks).toEqual(3);
});
