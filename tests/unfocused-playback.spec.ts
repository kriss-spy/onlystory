import { expect, test } from '@playwright/test';

test('the frame limit is opt-in and leaves auto reading and input active', async ({
  page,
}) => {
  await page.goto('/read/ba/ba-1?line=signal');
  const settings = page.getByRole('button', {
    name: 'Reader settings',
    exact: true,
  });
  const limit = page.getByRole('checkbox', {
    name: 'Lower the scene frame rate when the window loses focus',
  });
  await settings.click();
  await expect(limit).not.toBeChecked();
  await limit.press('Space');
  await expect(limit).toBeChecked();
  await page.reload();
  await settings.click();
  await expect(limit).toBeChecked();
  await expect(page.getByLabel('Reduce scene motion')).not.toBeChecked();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  await expect(page).toHaveURL(/line=decision/, { timeout: 15000 });
  await page.keyboard.press('2');
  await expect(page).toHaveURL(/line=follow/);
});
