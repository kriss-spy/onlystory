import { expect } from '@playwright/test';

const opening = 'gfl1--77-A-2';
const sideStory = 'gfl1--78-8-0';

export async function checkGfl1(page) {
  const origin = new URL(page.url()).origin;
  await page.goto(origin + '/games/gfl1?sort=release-newest');
  const card = page
    .locator('.event-row')
    .filter({ hasText: 'Quantum Fluctuations' });
  await card.locator('.direct-download').click();
  await expect(card).toContainText(/Downloaded|Retry/, {
    timeout: 15 * 60_000,
  });
  if (await card.getByText('Retry', { exact: true }).count()) {
    await page.locator('.app-header a[href="/downloads"]').click();
    throw new Error(
      'GFL1 event failed. ' +
        (await page.locator('.download-queue').innerText()).slice(0, 650),
    );
  }
  await expect(card.locator('.downloaded-mark')).toBeVisible();
  const ids = await page.evaluate(() =>
    Object.keys(
      JSON.parse(localStorage.getItem('onlystory.v1')).installed,
    ).filter((id) => id.startsWith('gfl1-')),
  );
  // This event contains 24 main and 6 side stories. Neither branch may silently disappear.
  expect(ids).toHaveLength(30);
  expect(ids).toEqual(expect.arrayContaining([opening, sideStory]));
  return { ids };
}

export async function reopenGfl1(page, { ids }) {
  const inventory = await page.evaluate(async (ids) => {
    const data = JSON.parse(localStorage.getItem('onlystory.v1'));
    const cache = await caches.open('onlystory.media.v1');
    const unique = new Set();
    let images = 0,
      audio = 0;
    for (const id of ids) {
      const paths = data.installations[id]?.files;
      if (!data.installed[id] || !paths?.length)
        throw Error('Lost installation ' + id);
      const script = paths.find((path) => path.endsWith('.json'));
      if (!script) throw Error('Missing chapter ' + id);
      const program = await (await cache.match(script))?.json();
      if (program?.id !== id || !program.nodes.length)
        throw Error('Invalid chapter ' + id);
      for (const path of paths) unique.add(path);
    }
    for (const url of unique) {
      const response = await cache.match(url);
      if (!response?.ok) throw Error('Missing cached file ' + url);
      if (url.endsWith('.png')) {
        const image = await createImageBitmap(await response.blob());
        image.close();
        images++;
      } else if (url.endsWith('.ogg')) {
        const blob = await response.blob();
        if (!blob.size || (await blob.slice(0, 4).text()) !== 'OggS')
          throw Error('Invalid audio ' + url);
        audio++;
      }
    }
    return { images, audio, chapters: ids.length, files: unique.size };
  }, ids);
  // Missing media can be non-fatal to the importer. A text-only install must fail this check.
  expect(inventory.images).toBeGreaterThan(0);
  expect(inventory.audio).toBeGreaterThan(0);
  const origin = new URL(page.url()).origin;
  for (const [id, line] of [
    [opening, 18],
    [sideStory, 1],
  ]) {
    const passage = id.slice('gfl1-'.length) + ':' + line;
    await page.goto(
      origin + '/read/gfl1/' + id + '?line=' + encodeURIComponent(passage),
    );
    const dialogue = page.locator('.dialogue-window');
    await expect(dialogue).toBeVisible({ timeout: 20000 });
    await expect(dialogue).toContainText(/\S/);
    if (id === opening)
      await page.waitForFunction(
        () =>
          [...document.images].some(
            (image) =>
              image.naturalWidth > 0 &&
              image.classList.contains('gfl1-character'),
          ),
        null,
        { timeout: 15000 },
      );
  }
  return inventory;
}
