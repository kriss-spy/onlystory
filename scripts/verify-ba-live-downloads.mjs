import { retryIds, localMediaBlocked } from './desktop-checks/ba-retry.mjs';
import { expect } from '@playwright/test';
import { verifyRestart } from './desktop-checks/launch.mjs';
import {
  startBa,
  finishBa,
  releaseBa,
  reopenBa,
  verifyBaMovies,
} from './desktop-checks/ba.mjs';
import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { cp, mkdtemp, rm, rename, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { localMusic } from './desktop-checks/ba-library.mjs';
const bundled = JSON.parse(
  readFileSync('src/generated/ba-stories.json', 'utf8'),
);
const all = process.argv.includes('--all');
const selected = process.argv
  .find((a) => a.startsWith('--groups='))
  ?.slice(9)
  .split(',');
if (all && selected) throw Error('Choose either --all or --groups');
const region = process.argv.find((a) => a.startsWith('--region='))?.slice(9);
if (region && !['jp', 'gl'].includes(region))
  throw Error('Expected --region=jp or --region=gl');
const regions = region ? [region] : all ? ['jp', 'gl'] : ['jp'];
const output = path.resolve(
  process.env.ONLYSTORY_VERIFICATION_ROOT ?? '.cache',
  'ba-native-verification',
);
mkdirSync(output, { recursive: true });

const log = path.join(
  output,
  process.env.BA_SWEEP_ID
    ? path.basename(process.env.BA_SWEEP_ID) + '.jsonl'
    : Date.now() + '.jsonl',
);
console.log('Native BA download results', log);
const record = (value) => appendFileSync(log, JSON.stringify(value) + '\n');
const previous = existsSync(log)
  ? readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  : [];
const retryLog = process.env.BA_RETRY_LOG;
if (retryLog && (!all || path.resolve(retryLog) === log))
  throw Error('Use --all and a separate log for retries');
const retry = retryLog
  ? retryIds(
      readFileSync(retryLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    )
  : null;
const originalScope = previous.find((e) => e.stage === 'retry list')?.ids;
if (previous.length) expect(retry ?? undefined).toEqual(originalScope);
else if (retry) record({ stage: 'retry list', ids: retry });
const done = new Set(
  previous.filter((e) => e.stage === 'cleaned').map((e) => e.id),
);
const failures = new Set();
const blocked = new Set();
for (const row of previous) {
  if (!done.has(row.id)) continue;
  if (row.blocked || localMediaBlocked(row.error)) blocked.add(row.id);
  if (row.stage === 'cleaned' && !row.passed && !blocked.has(row.id))
    failures.add(row.id);
}
const executablePath =
  process.env.ONLYSTORY_EXE && path.resolve(process.env.ONLYSTORY_EXE);
const setup = await localMusic(process.env.BA_MUSIC_LIBRARY);
async function copyCatalog(from, to) {
  for (const dir of ['Local Storage', 'IndexedDB', 'runtime-port.json'])
    await cp(path.join(from, dir), path.join(to, dir), { recursive: true });
}
const workers = Number(process.env.BA_SWEEP_WORKERS ?? 1);
if (!Number.isInteger(workers) || workers < 1 || workers > 6)
  throw Error('BA_SWEEP_WORKERS must be an integer from 1 to 6');
for (const region of regions) {
  const targets = retry?.filter((id) => id.startsWith('ba-' + region + '-'));
  if (targets?.every((id) => done.has(id))) continue;
  // Each Electron worker needs its own loopback port and browser storage.
  // The coordinator assigns batches synchronously across the shared queue.
  let catalog = previous.find(
    (e) => e.stage === 'catalog' && e.region === region,
  )?.ids;
  let cursor = 0;
  let verifiedCount = 0;
  const started = Date.now();
  async function runWorker(worker) {
    await new Promise((resolve) => setTimeout(resolve, worker * 4000));
    const seed = await mkdtemp(path.join(tmpdir(), 'onlystory-ba-catalog-'));
    try {
      let ids;
      await verifyRestart({
        executablePath,
        async online(page) {
          await page.locator('.app-header a[href="/downloads"]').click();
          await page
            .getByRole('link', { name: 'Storage', exact: true })
            .click();
          await page
            .getByRole('checkbox', { name: 'Sync story catalog on startup' })
            .uncheck();
          await page.locator('#ba-config-heading').click();
          await page
            .getByLabel('Blue Archive config region')
            .selectOption(region);
          const sync = page.getByRole('button', {
            name: 'Sync Blue Archive',
            exact: true,
          });
          await sync.click({ timeout: 240_000 });
          await expect(sync).toBeEnabled({ timeout: 240_000 });
          const stories = await page.evaluate(async (region) => {
            const read = (req) =>
              new Promise((resolve, reject) => {
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
              });
            const db = await read(indexedDB.open('onlystory.user-catalog.v1'));
            try {
              const snapshot = await read(
                db
                  .transaction('catalog')
                  .objectStore('catalog')
                  .get('snapshot'),
              );
              if (snapshot.syncState.ba?.region !== region)
                throw Error('Missing sync for ' + region);
              return snapshot.episodes
                .filter((e) => e.id.startsWith('ba-' + region + '-'))
                .map((e) => ({
                  id: e.id,
                  category: e.category,
                  count: e.content.count,
                }));
            } finally {
              db.close();
            }
          }, region);
          const available = [
            ...stories,
            ...bundled.filter((e) => e.id.startsWith('ba-' + region + '-')),
          ];
          if (!available.some((e) => e.category === 'Event'))
            throw Error('No events found for ' + region);
          if (
            all &&
            !available.some((e) => e.id === 'ba-' + region + '-10000010')
          )
            throw Error(
              'Missing opening event. Rebuild the candidate and its generated catalog together.',
            );
          const discovered = [...new Set(available.map((e) => e.id))].sort();

          if (catalog) expect(discovered).toEqual(catalog);
          else {
            catalog = discovered;
            record({ stage: 'catalog', region, ids: discovered });
          }
          if (targets) {
            const liveIds = new Set(discovered);
            expect(
              targets.filter((id) => !liveIds.has(id)),
              'Retry IDs missing from catalog',
            ).toEqual([]);
          }
          ids = (
            targets ??
            (all
              ? discovered
              : (selected ?? ['11010', '2401', '10000010', '10000005']).map(
                  (g) => 'ba-' + region + '-' + g,
                ))
          ).filter((id) => !done.has(id));
          console.log(
            region,
            ids.length,
            'remaining out of',
            discovered.length,
          );
        },
        beforeRestart: (profile) => copyCatalog(profile, seed),
      });
      const batchSize = all ? 8 : selected ? 3 : 1;
      const shared = path.join(seed, 'packs');
      while (cursor < ids.length) {
        const index = cursor;
        cursor += batchSize;
        const batch = ids.slice(index, index + batchSize);
        console.log(
          new Date().toISOString(),
          region,
          'worker',
          worker + 1,
          'assigned',
          index + batch.length,
          '/',
          ids.length,
          batch,
        );
        const fail = (id, stage, err) => {
          const limited = localMediaBlocked(err.message);
          (limited ? blocked : failures).add(id);
          record({
            id,
            stage: limited ? 'local media unavailable' : stage + ' failed',
            error: err.message,
          });
          console.error(id, err.message);
        };
        await verifyRestart({
          executablePath,
          setup,
          async prepareProfile(profile) {
            await copyCatalog(seed, profile);
            if (existsSync(shared))
              await rename(shared, path.join(profile, 'originals'));
          },
          async online(page) {
            const installed = [];
            // Refill free slots without waiting for the slowest transfer.
            const pending = [];
            const finish = async () => {
              const id = pending.shift();
              try {
                const item = await finishBa(page, id);
                installed.push(item);
                record({ stage: 'installed', ...item });
              } catch (err) {
                fail(id, 'installation', err);
              }
            };
            for (const id of batch) {
              if (pending.length === 3) await finish();
              try {
                await startBa(page, id);
                pending.push(id);
              } catch (err) {
                fail(id, 'installation', err);
              }
            }
            while (pending.length) await finish();
            if (all)
              await page.evaluate(async () => {
                const worker = await navigator.serviceWorker.ready;
                if (!(await worker.unregister()))
                  throw Error('Cannot reset worker registration');
              });
            return installed;
          },
          async beforeRestart(profile) {
            // Move the source cache out of the offline profile. The downloader
            // validates the retained packs again on use in the next batch.
            const originals = path.join(profile, 'originals');
            if (!all || !existsSync(originals)) return;
            await rename(originals, shared);
            const dir = path.join(shared, 'dynamic');
            if (!existsSync(dir)) return;
            const entries = await Promise.all(
              (await readdir(dir)).map(async (name) => {
                const file = path.join(dir, name);
                const { size, atimeMs } = await stat(file);
                return { file, size, atimeMs };
              }),
            );
            let budget = 1024 ** 3 / Math.min(workers, 2);
            for (const entry of entries.sort((a, b) => b.atimeMs - a.atimeMs)) {
              if (entry.size > budget) await rm(entry.file);
              else budget -= entry.size;
            }
          },
          async offline(page, installed) {
            for (const [i, item] of installed.entries()) {
              try {
                const movies = await verifyBaMovies(page, item.id);
                if (movies.length)
                  record({ id: item.id, stage: 'movies decoded', movies });
                await reopenBa(page, item);
                record({ id: item.id, stage: 'offline verified' });
              } catch (err) {
                fail(item.id, 'offline', err);
              }
              const removed = await releaseBa(
                page,
                item.id,
                installed.slice(i + 1).map((item) => item.id),
              );
              record({ id: item.id, stage: 'media removed', removed });
              console.log(
                new Date().toISOString(),
                item.id,
                'removed',
                removed,
                'of',
                item.files,
              );
            }
            return { region, installed: installed.length };
          },
        });
        for (const id of batch)
          record({
            id,
            stage: 'cleaned',
            passed: !failures.has(id) && !blocked.has(id),
            blocked: blocked.has(id),
          });
        verifiedCount += batch.length;
        console.log(
          new Date().toISOString(),
          region,
          'worker',
          worker + 1,
          'completed',
          verifiedCount,
          'in',
          Math.round((Date.now() - started) / 1000),
          'seconds',
        );
      }
    } finally {
      await rm(seed, { recursive: true, force: true });
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: all ? workers : 1 }, (_, i) =>
      runWorker(i).catch((error) => {
        console.error('Worker', i + 1, 'stopped', error);
        throw error;
      }),
    ),
  );
  const errors = results
    .filter((r) => r.status === 'rejected')
    .map((r) => r.reason);
  if (errors.length)
    throw new AggregateError(
      errors,
      'Incomplete sweep. Resume with the same BA_SWEEP_ID.',
    );
}
if (failures.size || blocked.size)
  throw Error(
    `${failures.size} BA checks failed, ${blocked.size} blocked by unavailable local media. See ${log}`,
  );
