import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { emptyData } from '../src/model';
import { compileStory } from '../scripts/ba-story.mjs';
import { openBaSnapshot } from '../scripts/inspect-ba.mjs';

const corrected = 'release/Onlystory-BA-ru-1.0.0.zip';
const zip = '.cache/ba-ru.zip';
test('a bad Russian ZIP never enables the translation', async ({ page }) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  await page.addInitScript(
    (data) => localStorage.setItem('onlystory.v1', JSON.stringify(data)),
    data,
  );
  await page.goto('/games/ba');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import ZIP' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'wrong.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('not a translation'),
  });
  await expect(
    page.getByText(/Import failed. Choose the translation ZIP/),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Download Russian/ }),
  ).toBeEnabled();
});

test('an existing JP download gains offline Russian text, choices and titles', async ({
  page,
}) => {
  test.skip(
    !existsSync(zip) ||
      !existsSync(corrected) ||
      !existsSync(
        '.cache/ba-sync/dynamic/0ceb1d1a0f118febb172c1a6e45d4cc7711b1fc4bb8718df035cf99a7825f159',
      ),
    'Requires cached JP database and both Russian ZIPs',
  );
  test.setTimeout(90000);
  const group = 11000,
    id = 'ba-jp-' + group;
  const { rows, db } = await openBaSnapshot('jp');
  const source = {
    GroupId: group,
    content: rows('ScenarioScript', group).filter((r) => !r.TeenMode),
  };
  const names = { DataList: rows('ScenarioCharacterName') };
  db.close();
  const chapter = compileStory(source, names, { tolerant: true });
  // Use a text-only installation to run without downloading game media.
  const url = '/private/ba-live/' + group + '/chapter.json';
  const episode = {
    id,
    game: 'ba',
    story: 'Test',
    title: 'Test',
    category: 'Main story',
    collectionId: 'ba-jp-prologue',
    order: 1,
    date: '',
    description: '',
    minutes: 1,
    origin: 'game',
    availability: 'remote',
    capabilities: [],
    nodes: [],
    assets: [url],
    textLocales: ['ja'],
    acquisition: 'ba-live-v1',
    entryNodeId: chapter.entryNodeId,
    content: {
      url,
      count: chapter.nodes.length,
      format: 'ba-text-v1',
    },
  };
  const data = emptyData();
  Object.assign(data.preferences, {
    autoSyncOnStartup: false,
    layout: 'text',
    textSpeed: 0,
    textLocale: 'ja',
  });
  data.installed[id] = true;
  data.installations = {
    [id]: { files: [url], voices: ['ja', 'zh-CN'], baIntegrity: 'verified' },
  };
  await page.route('**/seed', (route) =>
    route.fulfill({ body: '<html></html>', contentType: 'text/html' }),
  );
  await page.goto('/seed');
  await page.evaluate(
    async ({ data, episode, chapter }) => {
      const { hydrateUserCatalog, upsertUserCatalog } =
        await import('/src/downloads/user-catalog.ts');
      await hydrateUserCatalog();
      const cache = await caches.open('onlystory.media.v1');
      await cache.put(episode.content.url, Response.json(chapter));
      await upsertUserCatalog({ episodes: [episode] });
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
    },
    { data, episode, chapter },
  );
  await page.route(
    'https://api.github.com/repos/kriss-spy/onlystory/releases/tags/ba-ru-v1',
    (route) =>
      route.fulfill({
        json: {
          tag_name: 'ba-ru-v1',
          draft: false,
          prerelease: false,
          published_at: '2026-12-29',
          assets: [],
        },
      }),
  );
  await page.route('**/api/ba/russian', (route) =>
    route.fulfill({
      body: readFileSync(corrected),
      contentType: 'application/zip',
    }),
  );
  await page.goto('/games/ba');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page.getByRole('button', { name: /Download Russian/ }).click();
  await expect(page.getByLabel('Text language', { exact: true })).toHaveValue(
    'ru',
  );
  await expect(page.getByText('Installed version 1.0.0')).toBeVisible();
  await page
    .getByRole('button', { name: 'Update Russian translation' })
    .click();
  await expect(
    page.getByText('The Russian translation is up to date.'),
  ).toBeVisible();
  await page.getByLabel('Catalog language', { exact: true }).selectOption('ru');
  await page.route('**/api/**', (route) => route.abort());
  await page.goto('/read/ba/' + id + '?line=11000%3A12');
  const lang = page.getByRole('combobox', { name: 'Reading language' });
  await expect(lang).toHaveValue('ru');
  await expect(page.locator('.reader-header strong')).toContainText('Пролог');
  await expect(page.locator('.dialogue-window p')).toContainText(
    'Шиттим, Сенсей.',
  );
  const earlier = Object.fromEntries(
    [91, 105, 158, 164, 169].map((row) => [group + ':' + row, 's0']),
  );
  await page.goto(
    '/read/ba/' +
      id +
      '?line=11000%3A190&choices=' +
      encodeURIComponent(JSON.stringify(earlier)),
  );
  const choice = page.getByRole('button', { name: /Ты в порядке/ });
  await expect(choice).toBeVisible();
  await lang.selectOption('ja');
  await expect(choice).toHaveCount(0);
  await lang.blur();
  await page.keyboard.press('r');
  await choice.click();
  await expect(choice).toHaveCount(0);
  const branch = page.url();
  await page.reload();
  await expect(lang).toHaveValue('ru');
  await expect(page).toHaveURL(branch);
  await page
    .getByRole('button', { name: 'Reader settings', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Language', exact: true }).click();
  await page
    .getByRole('button', { name: 'Remove Russian translation' })
    .click();
  await expect(
    page.getByRole('button', { name: /Download Russian/ }),
  ).toBeVisible();
  await expect(page.getByLabel('Text language', { exact: true })).toHaveValue(
    'ja',
  );
  await expect(page).toHaveURL(branch);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import ZIP' }).click();
  await (await chooser).setFiles(zip);
  await expect(page.getByLabel('Text language', { exact: true })).toHaveValue(
    'ru',
  );
  await expect(page).toHaveURL(branch);
  await expect(page.getByText('Original fan translation')).toBeVisible();
  await page.unroute('**/api/**');
  await page
    .getByRole('button', { name: 'Update Russian translation' })
    .click();
  await expect(page.getByText('Installed version 1.0.0')).toBeVisible();
  await expect(page).toHaveURL(branch);
});
