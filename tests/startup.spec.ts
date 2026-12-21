import { test, expect } from '@playwright/test';

test('shows startup feedback while the application module is still in flight', async ({
  page,
}) => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\.(?:js|tsx)(?:\?|$)/, async (route) => {
    await waiting;
    await route.continue();
  });
  await page.goto('/', { waitUntil: 'commit' });
  const status = page.locator('#startup');
  try {
    await expect(status).toBeVisible();
    await expect(status).toHaveRole('status');
    await expect(status).toContainText('Onlystory');
  } finally {
    release();
  }
  await expect(page.getByLabel('Switch game')).toBeVisible();
  await expect(status).toHaveCount(0);
});

test('opening the catalog does not fetch chapter download instructions', async ({
  page,
}) => {
  let requests = 0;
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/pjsk-recipes/') || /\/pjsk-.*\.gz$/.test(path))
      requests++;
  });
  await page.goto('/');
  await expect(page.getByLabel('Switch game')).toBeVisible();
  expect(requests).toBe(0);
});
