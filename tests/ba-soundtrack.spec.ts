import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';
import prologue from '../src/downloads/ba/recipe.json' with { type: 'json' };

// Headless Chromium on Linux CI can fail to initialize a separate WebGL GPU process.
if (process.env.CI && process.platform === 'linux')
  test.use({ launchOptions: { args: ['--in-process-gpu'] } });

test('Blue Musphere follows audible BA music through seeks, silence and missing files', async ({
  page,
  context,
}) => {
  // Give each mock recording a distinct WAV metadata field. Match the
  // recording lookup to those fixtures so preflight verifies the real bytes.
  const { music } = prologue.assets;
  const demo = readFileSync('public/demo/music.wav');
  const tracks = new Map<string, Buffer>();
  const files = Object.values(music).map(({ url }, i) => {
    const body = Buffer.concat([
      demo,
      Buffer.from('JUNK'),
      Buffer.from([2, 0, 0, 0, i, 0]),
    ]);
    body.writeUInt32LE(body.length - 8, 4);
    tracks.set(url, body);
    return {
      url,
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  });
  // Playwright serves the recording index as a Vite module in development
  // and inside a JS chunk in the production browser test.
  await page.route(
    /\/(?:assets\/[^/]+\.js|src\/playback\/ba\/soundtrack\.json)(?:\?.*)?$/,
    async (route) => {
      const response = await route.fetch();
      let source = await response.text();
      if (source.includes('ba-bgm-009-original')) {
        for (const file of files) {
          const original = prologue.assets.files.find(
            (f) => f.url === file.url,
          )!;
          source = source.replaceAll(original.sha256, file.sha256);
        }
      }
      await route.fulfill({ response, body: source });
    },
  );
  const id = 'ba-gl-11000';
  const prefix = '/private/ba-gl/11000';
  const cues = [9, 0, 10034, 999, 9, 7777, 11, 29];
  const nodes = cues.map((_, row) => ({
    id: '11000:' + row,
    kind: 'text',
    speaker: 'Test',
    text: { ja: 'Line ' + row, en: 'Line ' + row, 'zh-CN': '' },
    scene: { background: 'platform', actors: [] },
    source: { row, script: '11000', contentId: 11000, index: row },
    next: row === cues.length - 1 ? '11000:end' : '11000:' + (row + 1),
  }));
  const end = {
    ...nodes[0],
    source: undefined,
    id: '11000:end',
    kind: 'end',
    next: undefined,
  };
  const chapter = {
    version: 1,
    id,
    entryNodeId: nodes[0].id,
    format: 'ba-text-v1',
    nodes: [...nodes, end],
  };
  const episode = {
    ...prologue.episode,
    id,
    entryNodeId: chapter.entryNodeId,
    acquisition: 'ba-live-v1',
    availability: 'available',
    assets: [],
    content: {
      format: chapter.format,
      url: prefix + '/chapter.json',
      sceneUrl: prefix + '/scene.json',
      count: chapter.nodes.length,
    },
  };
  const data = emptyData();
  await page.route('**/onlystory-local-library.json', (route) =>
    route.fulfill({ json: { version: 1, localLibrary: true } }),
  );
  Object.assign(data.preferences, {
    autoSyncOnStartup: false,
    textSpeed: 0,
    reducedMotion: true,
  });
  await page.addInitScript(
    ({ data, episode }) => {
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          episodes: [episode],
        }),
      );
    },
    { data, episode },
  );
  await page.route('**' + episode.content.url, (route) =>
    route.fulfill({ json: chapter }),
  );
  await page.route('**' + episode.content.sceneUrl, (route) =>
    route.fulfill({
      json: {
        version: 1,
        id,
        localImport: true,
        steps: chapter.nodes.map(({ id }, row) => ({
          id,
          rows: [
            { row, ScriptKr: '', TextJp: '', Sound: '', BGMId: cues[row] ?? 0 },
          ],
        })),
        assets: {
          music,
          files,
          characters: {},
          backgrounds: {},
          sounds: {},
          voices: {},
          effects: {},
          emotions: {},
          transitions: {},
        },
      },
    }),
  );
  // The file is lost after preflight. Playback must still handle that race.
  let lost = false;
  await page.route('**/music/*.ogg', (route) =>
    lost && route.request().url().endsWith('Theme_11.ogg')
      ? route.fulfill({ status: 404 })
      : route.fulfill({
          body: tracks.get(new URL(route.request().url()).pathname)!,
          contentType: 'audio/wav',
        }),
  );
  const atlas = 'https://millennium-robotics-lab.github.io/blue-musphere/';
  await context.route(atlas + '**', (route) =>
    route.fulfill({ body: 'Blue Musphere' }),
  );
  await page.goto('/read/ba/' + id);
  await expect(page.locator('[data-ba-integrity=warning]')).toContainText(
    '7777',
  );
  lost = true;
  await page.locator('[data-ba-continue]').click();
  const player = page.locator('.ba-now-playing');
  const link = player.getByRole('link');
  const next = page.getByRole('button', { name: 'Next passage', exact: true });
  const previous = page.getByRole('button', {
    name: 'Previous passage',
    exact: true,
  });
  await expect(page.getByTestId('ba-scene')).toHaveAttribute(
    'aria-busy',
    'false',
  );
  const enable = page.getByRole('button', { name: 'Enable scene audio' });
  if (await enable.isVisible()) await enable.click();
  await expect(link).toHaveText('Midsummer Cat');
  await expect(link).toHaveAttribute('href', atlas + '#ba-bgm-009-original');
  await page.keyboard.press('u');
  await expect(player).toBeHidden();
  await page.keyboard.press('u');
  await expect(link).toBeVisible();
  await page.keyboard.press('Control+,');
  await page.getByRole('tab', { name: 'Audio', exact: true }).click();
  const volume = page.getByRole('slider', { name: 'Music volume' });
  await volume.fill('0');
  await expect(player).toHaveCount(0);
  await volume.fill('0.5');
  await page.keyboard.press('Escape');
  await expect(link).toHaveText('Midsummer Cat');
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(link).toBeInViewport({ ratio: 1 });
  await next.click();
  await expect(link).toHaveText('Midsummer Cat');
  await next.click();
  await expect(link).toHaveText('Aoharu');
  const passage = page.url();
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await expect(popup).toHaveURL(atlas + '#ba-bgm-034-original');
  await popup.close();
  expect(page.url()).toBe(passage);
  await previous.click();
  await expect(link).toHaveText('Midsummer Cat');
  await next.click();
  await expect(link).toHaveText('Aoharu');
  await next.click();
  await expect(player).toHaveCount(0);
  await next.click();
  await expect(link).toHaveText('Midsummer Cat');
  await next.click();
  await expect(player).toHaveCount(0);
  await next.click();
  await expect(page.locator('.scene-notices')).toBeVisible();
  await expect(player).toHaveCount(0);
  await next.click();
  await expect(link).toHaveText('Alert');
  await next.click();
  await expect(player).toHaveCount(0);
});
