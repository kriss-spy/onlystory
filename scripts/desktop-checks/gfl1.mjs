import { expect } from '@playwright/test';

const opening = 'gfl1--77-A-2';
const replay = Array.from(
  { length: 24 },
  (_, i) => 'gfl1--77-A-' + 2 * (i + 1),
);
const appendix = ['1-0', '5-1', '8-0', '8-1', '8-2', '8-3'].map(
  (suffix) => 'gfl1--78-' + suffix,
);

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
  // The live replay table names only the 24 main scripts. The prepared
  // archive also includes six unplaced scripts from the original files.
  // Identify the source independently of which downloads succeeded.
  const live = await page.evaluate(async (id) => {
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await read(indexedDB.open('onlystory.user-catalog.v1'));
    try {
      const snapshot = await read(
        db.transaction('catalog').objectStore('catalog').get('snapshot'),
      );
      return snapshot?.recipes?.[id]?.kind === 'gfl1-live';
    } finally {
      db.close();
    }
  }, opening);
  const expected = live ? replay : [...replay, ...appendix];
  expect([...ids].sort()).toEqual([...expected].sort());
  return { ids };
}

export async function reopenGfl1(page, { ids }) {
  const sample = ids.includes(appendix[2]) ? appendix[2] : replay.at(-1);
  const inventory = await page.evaluate(
    async ({ ids, sample }) => {
      let samplePassage;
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
        // Re; starts on a silent montage. Test a real, visible line.
        if (id === sample)
          samplePassage = program.nodes.find(
            (node) =>
              node.kind === 'text' &&
              node.text.en.trim() &&
              !node.scene.autoAdvance &&
              !program.frames[node.id]?.hideDialogue,
          )?.id;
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
      return {
        images,
        audio,
        chapters: ids.length,
        files: unique.size,
        samplePassage,
      };
    },
    { ids, sample },
  );
  expect(inventory.samplePassage).toBeTruthy();
  // Missing media can be non-fatal to the importer. A text-only install must fail this check.
  expect(inventory.images).toBeGreaterThan(0);
  expect(inventory.audio).toBeGreaterThan(0);
  const origin = new URL(page.url()).origin;
  for (const [id, passage] of [
    [opening, opening.slice('gfl1-'.length) + ':18'],
    [sample, inventory.samplePassage],
  ]) {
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
