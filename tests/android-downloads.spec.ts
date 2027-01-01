import { expect, test } from '@playwright/test';

test('Android gives network guidance, shows the blocked host and retries from the download page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: {
        platform: 'android',
        readOriginal: async () => {
          if (sessionStorage.getItem('changedNetwork'))
            throw Error('Storage full');
          throw Error(
            'Network error (prod-clientpatch.bluearchiveyostar.com): timed out',
          );
        },
        cancelDownloads: async () => {},
      },
    });
  });
  await page.goto('/downloads/ba-jp-11000');
  await page
    .getByRole('button', { name: 'Download and import', exact: true })
    .click();
  const alert = page.locator('.acquisition-card [role=alert]');
  await expect(alert).toContainText('Try another network or connect to a VPN');
  await expect(alert).toContainText('prod-clientpatch.bluearchiveyostar.com');
  await page.evaluate(() => sessionStorage.setItem('changedNetwork', 'true'));
  await page.getByRole('button', { name: 'Retry download and import' }).click();
  await expect(alert).toHaveText('Storage full');
});

test('Android lets the reader retry just the failed sync', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'onlystoryDesktop', {
      value: {
        platform: 'android',
        fetchAllowlisted: async () => {
          const attempt = Number(sessionStorage.getItem('attempt') ?? 0) + 1;
          sessionStorage.setItem('attempt', String(attempt));
          throw Error(
            'Network error (raw.githubusercontent.com): attempt ' + attempt,
          );
        },
      },
    });
  });
  await page.goto('/downloads/storage');
  const settings = page.locator('[aria-labelledby=live-discovery-heading]');
  await settings.getByRole('button', { name: 'Sync GFL1' }).click();
  await expect(settings.getByRole('alert')).toContainText(
    'raw.githubusercontent.com',
  );
  await expect(settings.getByText(/connect to a VPN/)).toBeVisible();
  await settings.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(settings.getByRole('alert')).toContainText('attempt 2');
});
