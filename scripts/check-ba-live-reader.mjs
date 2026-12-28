import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { decodeRow, loadSqlJs } from '../src/downloads/ba/database.mjs';
import schema from './ba-jp-schema-1.73.json' with { type: 'json' };

// The Start Your Engines! prologue regressed when JP's lowercase "path"
// was ignored. Keep it alongside the newest event as a stable comparison.
const regressionGroup = 10058005;

// Send only the event rows and lookup tables needed for discovery to the
// browser. Preserve the original serialized records and their source order.
async function eventSample(plainBytes) {
  const SQL = await loadSqlJs();
  const db = new SQL.Database(plainBytes);
  const sample = new SQL.Database();
  try {
    const groups = new Set([regressionGroup]);
    const events = new Set();
    for (const name of [
      'EventContentScenario',
      'EventContentSeason',
      'ScenarioCharacterName',
      'ScenarioBGName',
      'BGM',
      'ScenarioTransition',
      'ScenarioScript',
    ]) {
      const table = name + 'DBSchema';
      const scripts = name === 'ScenarioScript';
      const columns = scripts ? 'GroupId, Bytes' : 'Bytes';
      sample.run(`CREATE TABLE ${table} (${columns})`);
      const insert = sample.prepare(
        `INSERT INTO ${table} VALUES (${scripts ? '?,?' : '?'})`,
      );
      const filter = scripts
        ? ` WHERE GroupId IN (${[...groups].join(',')})`
        : '';
      try {
        for (const row of db.exec(
          `SELECT ${columns} FROM ${table}${filter} ORDER BY rowid`,
        )[0].values) {
          if (name === 'EventContentScenario') {
            const event = decodeRow(row[0], name + 'Excel', schema);
            const group = Number([event.ScenarioGroupId].flat()[0]);
            if (
              Number.isSafeInteger(group) &&
              group > 0 &&
              !events.has(event.EventContentId)
            ) {
              groups.add(group);
              events.add(event.EventContentId);
            }
          }
          insert.run(row);
        }
      } finally {
        insert.free();
      }
    }
    return Buffer.from(sample.export());
  } finally {
    sample.close();
    db.close();
  }
}

export function validatePlan(plan, group) {
  if (!plan.inputs.length || !Object.keys(plan.assets.backgrounds).length)
    throw Error(`Group ${group} has no resolved backgrounds`);
  if (
    group === regressionGroup &&
    (!plan.assets.music[242] ||
      !plan.models.length ||
      !plan.assets.sounds.SE_Cartoon_02)
  )
    throw Error(
      'Group 10058005 lost BGM 242, sound effects or character models',
    );
  // The prologue needs a video catalog entry even though the app
  // only muxes the separate soundtrack when the user supplies it.
  if (
    group === regressionGroup &&
    !plan.inputs.some(
      (input) =>
        input.role === 'video' && input.filename === '10058_Title_Video.mp4',
    )
  )
    throw Error('Group 10058005 lost its title movie');
  const unresolved = plan.missing.filter((m) =>
    group === regressionGroup
      ? m.kind !== 'movie-soundtrack' ||
        m.reference !== 'Scenario/Event/10058_Title_Sound.ogg'
      : ['background', 'bgm'].includes(m.kind),
  );
  if (unresolved.length)
    throw Error(
      `Group ${group} unresolved references: ${JSON.stringify(unresolved.slice(0, 5))}`,
    );
  for (const input of plan.inputs)
    if (
      !input.url.endsWith('/' + input.filename) ||
      !(input.bytes > 0) ||
      !/^\d+$/.test(input.crc)
    )
      throw Error(
        `Group ${group} invalid ${input.role} catalog entry for ${input.filename}`,
      );
}

// This probe deliberately imports just the background images. The full
// catalog plan has already checked the other assets by reference.
export function validateSampleWarnings(warnings) {
  const unexpected = warnings.filter(
    (warning) =>
      !/^Missing BA (Sound|emotion sprite|music|video): /.test(warning) &&
      !/^Unresolved (sound|bgm|character-bundle): /.test(warning) &&
      !/^Missing BGMId \d+ at row \d+$/.test(warning) &&
      !/^Missing movie (for 10058005:\d+: 10058|10058 at row \d+)$/.test(
        warning,
      ),
  );
  if (unexpected.length)
    throw Error('Unexpected sample warnings: ' + unexpected.join(', '));
}

// Run inside the application origin so Vite loads the actual reader modules,
// SQLite WASM and import worker. No CDN requests are delegated to Chromium.
async function planChapters({ root, group }) {
  const ba = await import('/src/downloads/ba-live.ts');
  const { liveSoundPacks } = await import('/src/downloads/ba/live-sounds.ts');
  const { upsertUserCatalog } = await import('/src/downloads/user-catalog.ts');
  const { episodes, recipes } = await ba.discoverBaStoriesFromDatabase(
    new Uint8Array(await (await fetch('/monitor/db')).arrayBuffer()),
    { existingIds: new Set(), sourceKind: 'ba-local' },
  );
  const events = episodes
    .filter((e) => e.category === 'Event' && e.date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const target = events.find((e) => e.id === 'ba-jp-' + group);
  if (!target || !events[0])
    throw Error(
      'Expected dated live events and the Start Your Engines! prologue',
    );
  await upsertUserCatalog({
    episodes: [target],
    recipes: { [target.id]: recipes[target.id] },
  });
  const mediaCatalog = ba.parseBaMediaCatalog(
    await (await fetch('/monitor/media')).json(),
    root,
  );
  const bundleCatalog = ba.parseBaBundleCatalog(
    await (await fetch('/monitor/bundles')).json(),
    root,
  );
  const soundPacks = liveSoundPacks(bundleCatalog);
  return [...new Set([target, events[0]])].map((episode) => {
    const recipe = recipes[episode.id];
    const plan = ba.planBaChapterAssets({
      group: recipe.group,
      rows: recipe.cachedSource.content,
      characters: recipe.cachedCharacters.DataList,
      tables: recipe.cachedTables,
      mediaCatalog,
      bundleCatalog,
      soundPacks,
    });
    return { group: recipe.group, plan };
  });
}

async function importChapter({ group, names }) {
  const { importDynamicBaChapter } = await import('/src/downloads/ba-live.ts');
  const { getUserCatalogSnapshot } =
    await import('/src/downloads/user-catalog.ts');
  const { loadEpisode } = await import('/src/content.ts');
  const { emptyData } = await import('/src/model.ts');
  const episode = getUserCatalogSnapshot().episodes.find(
    (e) => e.id === 'ba-jp-' + group,
  );
  const images = await Promise.all(
    names.map(
      async (name, i) =>
        new File([await (await fetch('/monitor/' + i)).blob()], name),
    ),
  );
  const files = await importDynamicBaChapter(
    episode,
    images,
    new AbortController().signal,
    () => {},
  );
  const chapter = await loadEpisode(episode, true);
  const { backgrounds } = chapter.renderer.payload.assets;
  if (
    chapter.nodes.length < 2 ||
    Object.keys(backgrounds).length !== names.length ||
    Object.values(backgrounds).some((bg) => !files.includes(bg.url))
  )
    throw Error('Incomplete chapter or missing imported backgrounds');
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  data.installed[episode.id] = true;
  data.installations = { [episode.id]: { files, voices: ['ja', 'zh-CN'] } };
  localStorage.setItem('onlystory.v1', JSON.stringify(data));
  return chapter.nodes.length;
}

export async function checkLiveReader(plainBytes, root, downloader, origin) {
  const fixtures = new Map([['db', await eventSample(plainBytes)]]);
  for (const [key, path] of [
    ['media', 'MediaResources/Catalog/MediaCatalog.json'],
    ['bundles', 'Android_PatchPack/BundlePackingInfo.json'],
  ]) {
    const { bytes } = await downloader.fetchAllowlisted(root + '/' + path, {
      maxBytes: 32 * 1024 * 1024,
    });
    fixtures.set(key, Buffer.from(bytes));
  }
  let server, browser;
  try {
    if (!origin) {
      server = await createServer({
        logLevel: 'error',
        // A newly discovered worker dependency can trigger a Vite page
        // reload in the middle of the import. Isolate the monitor from HMR.
        cacheDir: 'node_modules/.vite-ba-monitor',
        server: { host: '127.0.0.1', port: 0, hmr: false },
      });
      await server.listen();
      origin = new URL(server.resolvedUrls.local[0]).origin;
    }
    browser = await chromium.launch({
      headless: false,
      args: ['--use-angle=gl', '--ignore-gpu-blocklist'],
    });
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== origin ||
        url.pathname.startsWith('/private/') ||
        url.pathname.startsWith('/api/')
      )
        return route.abort();
      if (url.pathname.startsWith('/monitor/'))
        return route.fulfill({ body: fixtures.get(url.pathname.slice(9)) });
      return route.continue();
    });
    await page.goto(origin + '/games/ba');
    const chapters = await page.evaluate(planChapters, {
      root,
      group: regressionGroup,
    });
    for (const { group, plan } of chapters) validatePlan(plan, group);
    // Fetch only verified visual files. Music, effects and models are checked
    // at planning time and deliberately omitted from this local folder import.
    const images = chapters[0].plan.inputs.filter(
      (i) => i.role === 'background',
    );
    for (const [index, image] of images.entries()) {
      if (
        !image.url.startsWith(root + '/MediaResources/') ||
        !/\.(png|jpg)$/i.test(image.filename)
      )
        throw Error('Unexpected JP image path');
      fixtures.set(
        String(index),
        Buffer.from(
          await downloader.readCatalogAsset({
            url: image.url,
            bytes: image.bytes,
            crc: image.crc,
            filename: image.filename,
          }),
        ),
      );
    }
    const passages = await page.evaluate(importChapter, {
      group: regressionGroup,
      names: images.map((i) => i.filename),
    });
    await page.goto(origin + '/read/ba/ba-jp-' + regressionGroup);
    const proceed = page.locator('[data-ba-continue]');
    await proceed.waitFor();
    validateSampleWarnings(
      await page.locator('.ba-integrity-issues li').allTextContents(),
    );
    await proceed.click();
    await page
      .locator(
        '[data-testid="ba-scene"][aria-busy="false"] .ba-background[style*="blob:"]',
      )
      .waitFor({ timeout: 20000 });
    if (await page.locator('.scene-notices').count())
      throw Error('Reader showed a scene error');
    return {
      group: regressionGroup,
      latestGroup: chapters.at(-1).group,
      passages,
      backgrounds: images.length,
    };
  } finally {
    await browser?.close();
    await server?.close();
  }
}
