// node scripts/benchmark-catalog-removal.mjs <base-ref> [repetitions]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { chromium } from 'playwright';

const [base, repetitions = '3'] = process.argv.slice(2);
assert(base && Number.isSafeInteger(+repetitions) && +repetitions > 0);
const file = 'src/downloads/user-catalog.ts';
const versions = [
  [
    base,
    execFileSync('git', ['show', base + ':' + file], { encoding: 'utf8' }),
  ],
  ['working tree', readFileSync(file, 'utf8')],
].map(([name, code]) => [name, stripTypeScriptTypes(code)]);

async function measure(browser, code, { n, seeded, unrelated, rate }) {
  const page = await browser.newPage();
  try {
    await page.route('https://bench.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    );
    await page.goto('https://bench.test/');
    await page.context().setOffline(true);
    await page.evaluate(
      async ({ code, n, seeded, unrelated }) => {
        const module = URL.createObjectURL(
          new Blob([code], { type: 'text/javascript' }),
        );
        const catalog = await import(module);
        const episodes = Array.from({ length: n }, (_, i) => ({
          id: 'ba-gl-' + i,
          game: 'ba',
          story: 'Sample ' + i,
          title: 'Story ' + i,
          assets: ['/text/' + i, '/scene/' + i],
          dynamicSource: { kind: 'ba-live', discoveredAt: '2026-01-01' },
        }));
        const recipes = Object.fromEntries(
          episodes.map(({ id, assets }, group) => [
            id,
            {
              kind: 'ba-live',
              episodeId: id,
              region: 'gl',
              group,
              contentUrl: assets[0],
              sceneUrl: assets[1],
            },
          ]),
        );
        await catalog.upsertUserCatalog({ episodes, recipes });
        const cache = await caches.open('onlystory.media.v1');
        for (let i = 0; i < seeded + unrelated; i += 20) {
          await Promise.all(
            Array.from(
              { length: Math.min(20, seeded + unrelated - i) },
              (_, j) =>
                cache.put(
                  (i + j < seeded ? '/text/' : '/remote/') + (i + j),
                  new Response('abc'),
                ),
            ),
          );
        }
        const ids = episodes.map((ep) => ep.id);
        const keepUrls = new Set(['/text/0']);
        window.measure = async () => {
          let deletes = 0,
            scans = 0;
          const { delete: remove, keys } = Cache.prototype;
          Cache.prototype.delete = function (...args) {
            deletes++;
            return remove.apply(this, args);
          };
          Cache.prototype.keys = function (...args) {
            scans++;
            return keys.apply(this, args);
          };
          const start = performance.now();
          const result = await catalog.removeUserEpisodes(ids, { keepUrls });
          const ms = performance.now() - start;
          return {
            ms,
            deletes,
            scans,
            removed: result.removedIds.length,
            deleted: result.deletedCacheEntries,
            remaining: (await keys.call(cache)).length,
          };
        };
      },
      { code, n, seeded, unrelated },
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const result = await page.evaluate(() => window.measure());
    assert.equal(result.removed, n);
    assert.equal(result.deleted, Math.max(0, seeded - 1));
    assert.equal(result.remaining, unrelated + Math.min(1, seeded));
    return result;
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  console.error('Chromium', browser.version());
  for (const [n, seeded, unrelated, rate] of [
    [8, 0, 0, 1],
    [2000, 0, 0, 1],
    [2000, 48, 1000, 1],
    [2000, 0, 0, 4],
    [2000, 48, 1000, 4],
  ]) {
    const input = { n, seeded, unrelated, rate };
    for (let run = 1; run <= Number(repetitions); run++) {
      for (const [name, code] of run % 2 ? versions : versions.toReversed()) {
        console.log(
          JSON.stringify({
            name,
            run,
            ...input,
            ...(await measure(browser, code, input)),
          }),
        );
      }
    }
  }
} finally {
  await browser.close();
}
