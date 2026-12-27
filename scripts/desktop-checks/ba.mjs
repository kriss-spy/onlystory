import { expect } from '@playwright/test';

// Stay inside BrowserRouter. Rehydrating the entire source database for every
// chapter turns a full catalog run into thousands of redundant IndexedDB reads.
async function navigate(page, target) {
  const route = (path) =>
    page.evaluate((path) => {
      history.pushState(
        { idx: (history.state?.idx ?? 0) + 1, key: crypto.randomUUID() },
        '',
        path,
      );
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: history.state }),
      );
    }, path);
  // Unmount the previous chapter before looking for a new success indicator.
  await route('/bookmarks');
  await page.getByRole('searchbox', { name: 'Search bookmarks' }).waitFor();
  await route(target);
}

export async function startBa(page, id) {
  await navigate(page, '/downloads/' + id);
  await page
    .getByRole('button', { name: 'Download and import', exact: true })
    .click();
}
export async function installBa(page, id) {
  await startBa(page, id);
  return finishBa(page, id, false);
}
export async function finishBa(page, id, revisit = true) {
  if (revisit) await navigate(page, '/downloads/' + id);
  const result = page
    .locator(
      '.acquisition-card .success-text, .acquisition-card [role="alert"]',
    )
    .first();
  await result.waitFor({ timeout: 600_000 });
  if ((await result.getAttribute('role')) === 'alert')
    throw Error(id + ' failed: ' + (await result.innerText()));
  await page.waitForFunction(
    (id) =>
      JSON.parse(localStorage.getItem('onlystory.v1') ?? '{}').installed?.[id],
    id,
  );
  const files = await page.evaluate((id) => {
    const data = JSON.parse(localStorage.getItem('onlystory.v1'));
    return data.installed[id] && data.installations[id]?.files.length;
  }, id);
  expect(files, id + ' installation').toBeGreaterThan(2);
  return { id, files };
}

export async function reopenBa(page, { id }) {
  await navigate(page, '/read/ba/' + id);
  const rejected = page.locator(
    '[data-ba-integrity="failed"], [data-ba-integrity="warning"]',
  );
  const scene = page.locator(
    '[data-testid="ba-scene"][aria-busy="false"], video',
  );
  const interaction = page.locator(
    '.ba-touch-target, .ba-cutscene-notice button',
  );
  const error = page.locator('.ba-stage [role="alert"]');
  const playback = scene.or(interaction).or(error);
  async function ready() {
    for (let step = 0; step < 12; step++) {
      await playback.first().waitFor({ timeout: 180000 });
      if (await error.count())
        throw Error(id + ' renderer failed: ' + (await error.innerText()));
      if (await interaction.count()) {
        await interaction.first().click();
        continue;
      }
      await expect(scene.first()).toBeVisible();
      return;
    }
    throw Error(id + ' did not advance beyond opening interactions');
  }
  await rejected.or(playback).first().waitFor({ timeout: 180_000 });
  if (await rejected.count()) {
    const report = await rejected.innerText();
    if ((await rejected.getAttribute('data-ba-integrity')) === 'warning') {
      await rejected.locator('[data-ba-continue]').click();
      await ready();
      throw Error(id + ' opened offline with warnings: ' + report);
    }
    throw Error(id + ' offline integrity: ' + report);
  }
  await ready();
  return id;
}

// The profile is disposable. Release story media as soon as the offline
// reader unmounts. Keep any files referenced by later stories in this batch.
export async function releaseBa(page, id, remaining) {
  await navigate(page, '/bookmarks');
  return page.evaluate(
    async ({ id, remaining }) => {
      const { installations } = JSON.parse(
        localStorage.getItem('onlystory.v1'),
      );
      const keep = new Set(
        remaining.flatMap((key) => installations[key].files),
      );
      const cache = await caches.open('onlystory.media.v1');
      const files = installations[id].files.filter((file) => !keep.has(file));
      const removed = await Promise.all(
        files.map((file) => cache.delete(file)),
      );
      return removed.filter(Boolean).length;
    },
    { id, remaining },
  );
}

// Opening the reader alone does not exercise a movie later in the story.
// Probe the local copy after restart, including a seek near the end.
export async function verifyBaMovies(page, id) {
  return page.evaluate(async (id) => {
    const { installations } = JSON.parse(localStorage.getItem('onlystory.v1'));
    const movies = installations[id].files.filter((url) => /\.mp4$/i.test(url));
    if (!movies.length) return [];
    const cache = await caches.open('onlystory.media.v1');
    for (const file of movies) {
      const response = await cache.match(file);
      if (!response?.ok) throw Error('Missing offline video ' + file);
      const video = document.createElement('video');
      const url = URL.createObjectURL(await response.blob());
      const wait = (event, action) =>
        new Promise((resolve, reject) => {
          const finish = (error) => {
            clearTimeout(timer);
            video.removeEventListener(event, ready);
            video.removeEventListener('error', failed);
            if (error) reject(error);
            else resolve();
          };
          const ready = () => finish();
          const failed = () =>
            finish(
              Error(
                'Cannot decode ' + file + ' ' + (video.error?.message ?? event),
              ),
            );
          const timer = setTimeout(failed, 30000);
          video.addEventListener(event, ready);
          video.addEventListener('error', failed);
          action();
        });
      try {
        video.preload = 'auto';
        await wait('loadeddata', () => {
          video.src = url;
        });
        if (
          !video.videoWidth ||
          !video.videoHeight ||
          !Number.isFinite(video.duration) ||
          video.duration <= 0
        )
          throw Error('Invalid video metadata ' + file);
        await wait('seeked', () => {
          video.currentTime = video.duration * 0.95;
        });
      } finally {
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
      }
    }
    return movies;
  }, id);
}
