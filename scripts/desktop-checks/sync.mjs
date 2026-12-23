import { expect } from '@playwright/test';

const group = 90002100;
const story = `ba-jp-${group}`;
const timeout = 240_000;
const games = {
  pjsk: 'Project SEKAI',
  ba: 'Blue Archive',
  gfl1: "Girls' Frontline 1",
};

// An unchanged game may be entirely bundled. Check its successful timestamp
// and version, and verify any new stories actually reached durable storage.
async function catalogEvidence(page) {
  const result = await page.evaluate(async (story) => {
    const read = (request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await read(indexedDB.open('onlystory.user-catalog.v1'));
    try {
      const store = db.transaction('catalog').objectStore('catalog');
      const { episodes, recipes, syncState, sourceParts } = await read(
        store.get('snapshot'),
      );
      const counts = {};
      for (const episode of episodes)
        counts[episode.game] = (counts[episode.game] ?? 0) + 1;
      const recipe = recipes[story];
      let source = recipe?.cachedSource;
      // The localStorage fallback omits source rows. A title alone cannot
      // demonstrate that a discovered chapter is still importable offline.
      for (let part = 0; !source && part < sourceParts; part++) {
        const rows = await read(store.get(['ba-source', part]));
        source = rows?.find(([id]) => id === story)?.[1];
      }
      return {
        counts,
        syncState,
        story: episodes.find((episode) => episode.id === story)?.id,
        region: recipe?.region,
        group: source?.GroupId,
        rows: source?.content.length ?? 0,
      };
    } finally {
      db.close();
    }
  }, story);

  for (const game of Object.keys(games)) {
    const state = result.syncState[game];
    expect(state, `${game} catalog sync`).toBeDefined();
    expect(Date.parse(state.lastSyncedAt)).toBeGreaterThan(0);
    expect(state.version).toBeTruthy();
    expect(state.discoveredCount).toBe(result.counts[game] ?? 0);
  }
  expect(result.syncState.ba.region).toBe('jp');
  expect(result).toMatchObject({ story, region: 'jp', group });
  expect(result.rows).toBeGreaterThan(0);
  return result;
}

export async function checkSync(page) {
  // Navigate in-app so the check started at launch is not replaced by a reload.
  await page.locator('.app-header a[href="/downloads"]').click();
  await page.getByRole('link', { name: 'Storage', exact: true }).click();
  const section = page.locator(
    'section[aria-labelledby="live-discovery-heading"]',
  );
  const summary = section.locator('.sync-status-summary');
  const check = section.getByRole('button', {
    name: 'Check for updates',
    exact: true,
  });
  await expect(
    section.getByRole('checkbox', { name: 'Sync story catalog on startup' }),
  ).toBeChecked();

  async function completed(trigger) {
    await expect(summary).toContainText('Last checked:', { timeout });
    await expect(check).toBeEnabled({ timeout });
    const message = await summary.locator('p').first().innerText();
    const errors = await section.getByRole('alert').allInnerTexts();
    expect(errors, `${trigger} sync: ${message}`).toEqual([]);
    expect(message).not.toMatch(/failed|offline/i);
    for (const name of Object.values(games)) {
      expect(message).toContain(name);
      await expect(
        section.getByText(`${name} last synced:`, { exact: false }),
      ).toBeVisible();
    }
    const catalog = await catalogEvidence(page);
    const version = catalog.syncState.ba.version;
    if (version.startsWith('JP snapshot ')) {
      expect(message).toContain(`Blue Archive ${version} (`);
      expect(message).toMatch(/(live version|JP [\d.]+ catalog) unavailable\)/);
      await expect(page.locator('.sync-status-button')).toHaveAttribute(
        'data-sync-status',
        'snapshot',
      );
    }
    return { message, catalog };
  }

  const startup = await completed('startup');
  await check.click();
  const manual = await completed('manual');
  // Project SEKAI refreshes the sync timestamp even for an unchanged catalog.
  expect(
    Date.parse(manual.catalog.syncState.pjsk.lastSyncedAt),
  ).toBeGreaterThan(Date.parse(startup.catalog.syncState.pjsk.lastSyncedAt));
  return {
    startup: startup.message,
    manual: manual.message,
    catalog: manual.catalog,
  };
}

export async function reopenSync(page, evidence) {
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/games/ba/routes/chronology?at=${group}`);
  const link = page.locator(`[data-story-id="${story}"]`);
  await expect(link).toBeVisible({ timeout: 45_000 });
  await expect(link).toHaveAttribute('aria-current', 'step');
  const target = new URL(await link.getAttribute('href'), origin);
  expect(target.pathname).toBe(`/read/ba/${story}`);
  expect(target.searchParams.get('route')).toBe('chronology');
  expect(await catalogEvidence(page)).toEqual(evidence.catalog);
  return { story, href: target.pathname + target.search };
}
