import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

test('BA voice imports survive reload, wait for playback and clear without changing the story', async ({
  page,
}) => {
  const data = emptyData();
  Object.assign(data.preferences, {
    autoSyncOnStartup: false,
    textSpeed: 0,
    autoDelay: 0.5,
    layout: 'text',
  });
  const episode = {
    id: 'ba-jp-990001',
    game: 'ba',
    title: 'Voice import',
    story: 'Dialogue',
    collectionId: 'ba-test',
    category: 'Main story',
    order: 1,
    date: '',
    minutes: 1,
    description: '',
    availability: 'available',
    origin: 'game',
    textLocales: ['en', 'ja'],
    assets: [],
    nodes: [],
    capabilities: [],
    entryNodeId: '990001:0',
    content: {
      url: '/private/ba-live/990001/chapter.json',
      count: 3,
      format: 'ba-text-v1',
    },
  };
  data.installed[episode.id] = true;
  await page.addInitScript(
    ({ data, episode }) => {
      if (!localStorage.getItem('onlystory.v1'))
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
    { data, episode },
  );
  await page.route('**/private/ba-live/990001/chapter.json', (route) =>
    route.fulfill({
      json: {
        id: episode.id,
        entryNodeId: episode.entryNodeId,
        version: 1,
        format: 'ba-text-v1',
        nodes: [0, 5, 'end'].map((row, index) => ({
          id: '990001:' + row,
          kind: row === 'end' ? 'end' : 'text',
          speaker: 'Test',
          text: { en: 'Line ' + row, ja: 'Line ' + row, 'zh-CN': '' },
          scene: { background: 'platform', actors: [] },
          source: { row, script: '990001', contentId: 990001, index },
          next:
            index === 0 ? '990001:5' : index === 1 ? '990001:end' : undefined,
        })),
      },
    }),
  );
  const audioSettings = async () => {
    await page
      .getByRole('button', { name: 'Reader settings', exact: true })
      .click();
    await page.getByRole('tab', { name: 'Audio' }).click();
  };
  await page.goto('/read/ba/ba-jp-990001');
  await audioSettings();
  const file = {
    name: '990001_0.wav',
    mimeType: 'audio/wav',
    buffer: readFileSync('public/demo/voice.wav'),
  };
  const picker = page.locator('input[accept=".mp3,.ogg,.wav"]');
  await picker.setInputFiles([file, { ...file, name: '990001_0.mp3' }]);
  await expect(page.getByRole('alert')).toContainText('no duplicate IDs');
  await picker.setInputFiles(file);
  await expect(page.getByText('Local voice clips: 1')).toBeVisible();
  await page.reload();
  const audio = page.locator('audio').first();
  await expect(audio).toHaveAttribute('src', /^blob:/);
  await page.getByRole('button', { name: 'Auto reading', exact: true }).click();
  const enable = page.getByRole('button', {
    name: 'Enable audio',
    exact: true,
  });
  if (await enable.isVisible()) await enable.click();
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThan(0.7);
  await expect(page.locator('.dialogue-window p')).toHaveText('Line 0');
  await expect(page.locator('.dialogue-window p')).toHaveText('Line 5', {
    timeout: 10000,
  });
  await expect(audio).not.toHaveAttribute('src', /^blob:/);
  await audioSettings();
  await page.getByRole('button', { name: 'Remove voices' }).click();
  await page
    .getByRole('button', { name: 'Remove all imported voices' })
    .click();
  await expect(page.getByText('Local voice clips: 0')).toBeVisible();
  await page.goto('/read/ba/ba-jp-990001?line=990001%3A0');
  await expect(page.locator('.dialogue-window p')).toHaveText('Line 0');
  await expect(audio).not.toHaveAttribute('src', /^blob:/);
});
