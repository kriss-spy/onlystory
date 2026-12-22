import { expect } from '@playwright/test';

// A small built-in chapter with voiced dialogue, music, a background and Live2D.
const chapter = 'pjsk-cn-event-1000065';

export async function checkPjsk(page) {
  const origin = new URL(page.url()).origin;
  await page.goto(origin + '/games/pjsk/events/pjsk-cn-event-9');
  const row = page.locator(`[data-story-id="${chapter}"]`);
  await row.locator('.direct-download').click();
  await row
    .locator('.installed-check, .download-error')
    .waitFor({ timeout: 240_000 });
  const error = row.locator('.download-error');
  if (await error.count())
    throw Error('PJSK download failed. ' + (await error.getAttribute('title')));
  await expect(row.locator('.downloaded-mark')).toBeVisible();
  return { id: chapter };
}

export async function reopenPjsk(page, { id }) {
  expect(id).toBe(chapter);
  const origin = new URL(page.url()).origin;
  const inventory = await page.evaluate(async (id) => {
    const data = JSON.parse(localStorage.getItem('onlystory.v1'));
    const cache = await caches.open('onlystory.media.v1');
    const [manifest] = data.installations[id]?.files ?? [];
    if (!data.installed[id] || !manifest) throw Error('Lost PJSK installation');
    const inventory = await (await cache.match(manifest))?.json();
    if (inventory?.id !== id || !inventory.files?.length)
      throw Error('Invalid PJSK inventory');
    const decoder = new OfflineAudioContext(1, 1, 44100);
    let audio = 0,
      images = 0,
      models = 0,
      passages = 0,
      steps = 0;
    let textUrl;
    for (const url of inventory.files) {
      const response = await cache.match(url);
      if (!response?.ok) throw Error('Missing cached file ' + url);
      const blob = await response.blob();
      if (!blob.size) throw Error('Empty cached file ' + url);
      if (url.endsWith('.mp3')) {
        const track = await decoder.decodeAudioData(await blob.arrayBuffer());
        if (!track.duration) throw Error('Empty audio ' + url);
        audio++;
      } else if (/\.(png|webp)$/.test(url)) {
        const image = await createImageBitmap(blob);
        image.close();
        images++;
      } else if (url.endsWith('.moc3')) {
        if ((await blob.slice(0, 4).text()) !== 'MOC3')
          throw Error('Invalid Live2D model ' + url);
        models++;
      } else if (url.endsWith('.json')) {
        const value = JSON.parse(await blob.text());
        if (value.format === 'pjsk-text-v1' && value.id === id) {
          textUrl = url;
          passages = value.nodes.length;
        }
        if (value.scenarioId === 'event_09_01') steps = value.steps.length;
      }
    }
    return {
      files: inventory.files.length,
      audio,
      images,
      models,
      passages,
      steps,
      textUrl,
    };
  }, id);
  const { textUrl, ...counts } = inventory;
  expect(counts).toMatchObject({
    audio: 14,
    images: 2,
    models: 1,
    passages: 17,
    steps: 17,
  });
  await page.goto(origin + '/read/pjsk/' + id);
  const stage = page.getByTestId('scene-stage');
  await expect(stage).toHaveAttribute('aria-busy', 'false', {
    timeout: 45_000,
  });
  const layers = page.getByTestId('pjsk-layers');
  await expect(layers.locator('canvas')).toBeVisible();
  const scene = await layers.evaluate((node) => {
    const diagnostics = node.playbackDiagnostics;
    return { index: diagnostics.index, models: diagnostics.models.length };
  });
  expect(scene).toEqual({ index: 0, models: counts.models });
  const line = page.locator('.dialogue-window > p');
  await expect(line).toBeVisible({ timeout: 30_000 });
  const matches = await line.evaluate(async (node, url) => {
    const cache = await caches.open('onlystory.media.v1');
    const text = await (await cache.match(url)).json();
    const expected = text.nodes[0].text['zh-CN'].trim();
    return !!expected && node.innerText.trim() === expected;
  }, textUrl);
  expect(
    matches,
    'Offline PJSK dialogue must match the downloaded opening',
  ).toBe(true);
  await expect(page.getByRole('alert')).toHaveCount(0);
  return counts;
}
