import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';
import recipe from '../src/downloads/ba/recipe.json' with { type: 'json' };

test.beforeEach(async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript(
    ({ data, episode }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          episodes: [episode],
          recipes: {},
          covers: {},
          syncState: {},
        }),
      );
    },
    { data, episode: recipe.episode },
  );
  await page.goto('/downloads/' + recipe.episode.id);
});

function original({ filename, bytes }: (typeof recipe.inputs)[number]) {
  return {
    name: filename,
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(bytes),
  };
}

test('reselecting originals replaces only overlapping names', async ({
  page,
}) => {
  const picker = page.getByLabel('Choose original files', { exact: true });
  const status = page
    .locator('section[aria-labelledby="originals-title"]')
    .getByRole('status');
  const [first, second] = recipe.inputs.slice(0, 2).map(original);
  await picker.setInputFiles([first, second]);
  await expect(status).toHaveText(/^2 \/ /);

  await picker.setInputFiles([{ ...second, buffer: Buffer.alloc(0) }]);
  await expect(status).toHaveText(/^1 \/ /);
  await picker.setInputFiles([]);
  await expect(status).toHaveText(/^1 \/ /);
  await picker.setInputFiles([second]);
  await expect(status).toHaveText(/^2 \/ /);
});

test('duplicate names in a batch survive until the next replacement', async ({
  page,
}) => {
  const picker = page.getByLabel('Choose original files', { exact: true });
  const status = page
    .locator('section[aria-labelledby="originals-title"]')
    .getByRole('status');
  const file = original(recipe.inputs[0]);
  const empty = { ...file, buffer: Buffer.alloc(0) };
  await picker.setInputFiles([empty, file, empty]);
  await expect(status).toHaveText(/^1 \/ /);
  await picker.setInputFiles([empty]);
  await expect(status).toHaveText(/^0 \/ /);
});
