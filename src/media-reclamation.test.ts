import { afterEach, expect, test, vi } from 'vitest';
import { emptyData, type AppData } from './model';
import {
  cancelRemoval,
  reclaimRemovedMedia,
  retainRemovedMedia,
  REMOVAL_RETENTION_MS,
  restoreRemovedInstallations,
} from './media-reclamation';
import { savePjskInventory } from './downloads/pjsk-inventory';

afterEach(() => vi.unstubAllGlobals());
function memoryCache() {
  vi.stubGlobal('location', { href: 'http://localhost/' });
  const records = new Map<string, Response>();
  const path = (key: RequestInfo | URL) =>
    new URL(key instanceof Request ? key.url : String(key), 'http://localhost/')
      .pathname;
  const cache = {
    match: async (key: RequestInfo | URL) => records.get(path(key))?.clone(),
    put: async (key: RequestInfo | URL, response: Response) => {
      records.set(
        path(key),
        new Response(await response.arrayBuffer(), {
          headers: response.headers,
        }),
      );
    },
    delete: async (key: RequestInfo | URL) => records.delete(path(key)),
    keys: async () =>
      [...records.keys()].map((key) => new Request('http://localhost' + key)),
  } as unknown as Cache;
  vi.stubGlobal('caches', { open: async () => cache });
  return cache;
}
function installed(files: Record<string, string[]>): AppData {
  return {
    ...emptyData(),
    installed: Object.fromEntries(Object.keys(files).map((id) => [id, true])),
    installations: Object.fromEntries(
      Object.entries(files).map(([id, files]) => [
        id,
        { files, voices: ['ja'] },
      ]),
    ),
  };
}
test('Undo after a new-language reinstall restores both dependency sets without discarding newer installs', () => {
  const snapshot = installed({ story: ['/private/old-ja'] });
  const current = installed({
    story: ['/private/new-cn'],
    other: ['/private/other'],
  });
  current.installations!.story.voices = ['zh-CN'];
  const restored = restoreRemovedInstallations(current, snapshot, ['story']);
  expect(restored.installations!.story.files).toEqual([
    '/private/old-ja',
    '/private/new-cn',
  ]);
  expect(restored.installations!.story.voices).toEqual(['ja', 'zh-CN']);
  expect(restored.installed.other).toBe(true);
});
test('removal dry run protects shared objects, shell files, unlisted cache entries and Undo, then reclaims only unreachable media', async () => {
  const cache = memoryCache();
  const state = installed({
    first: ['/private/first.bin', '/private/shared.bin', '/vendor/core.js'],
    second: ['/private/shared.bin'],
  });
  for (const path of [
    '/private/first.bin',
    '/private/shared.bin',
    '/vendor/core.js',
    '/private/unlisted.bin',
  ])
    await cache.put(
      path,
      new Response('abc', { headers: { 'Content-Length': '3' } }),
    );
  const key = await retainRemovedMedia(cache, state, ['first'], 0);
  state.installed.first = false;
  expect((await reclaimRemovedMedia(() => state, { now: 1 })).files).toEqual(
    [],
  );
  const report = await reclaimRemovedMedia(() => state, {
    now: REMOVAL_RETENTION_MS,
  });
  expect(report.files).toEqual(['/private/first.bin']);
  expect(report.bytes).toBe(3);
  expect(await cache.match('/private/first.bin')).toBeDefined();
  await reclaimRemovedMedia(() => state, {
    now: REMOVAL_RETENTION_MS,
    dryRun: false,
  });
  expect(await cache.match('/private/first.bin')).toBeUndefined();
  expect(await cache.match('/private/shared.bin')).toBeDefined();
  expect(await cache.match('/vendor/core.js')).toBeDefined();
  expect(await cache.match('/private/unlisted.bin')).toBeDefined();
  expect(await cache.match(key)).toBeUndefined();
});
test('Undo and a later installation preserve removed media across a new cleanup pass', async () => {
  const cache = memoryCache();
  const state = installed({ story: ['/private/a'] });
  await cache.put('/private/a', new Response('a'));
  const key = await retainRemovedMedia(cache, state, ['story']);
  state.installed.story = false;
  vi.spyOn(cache, 'delete').mockRejectedValueOnce(Error('write failed'));
  expect(await cancelRemoval(cache, key)).toBe(false);
  expect(await cache.match(key)).toBeDefined();
  expect(await cancelRemoval(cache, key)).toBe(true);
  expect(await cancelRemoval(cache, key)).toBe(false);
  state.installed.story = true;
  expect(
    (await reclaimRemovedMedia(() => state, { now: 100_000, dryRun: false }))
      .files,
  ).toEqual([]);
  await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  state.installed.newStory = true;
  state.installations!.newStory = { files: ['/private/a'], voices: ['ja'] };
  expect(
    (await reclaimRemovedMedia(() => state, { now: 100_000, dryRun: false }))
      .files,
  ).toEqual([]);
  expect(await cache.match('/private/a')).toBeDefined();
});
test('nested installation inventories protect shared media, and missing inventories block unsafe deletion', async () => {
  const cache = memoryCache();
  const inventory = await savePjskInventory(cache, 'other', [
    '/private/shared',
  ]);
  const state = installed({
    story: ['/private/shared', '/private/only'],
    other: inventory,
  });
  await cache.put('/private/shared', new Response('shared'));
  await cache.put('/private/only', new Response('only'));
  await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  expect(
    (await reclaimRemovedMedia(() => state, { now: 100_000 })).files,
  ).toEqual(['/private/only']);
  await cache.delete(inventory[0]);
  const report = await reclaimRemovedMedia(() => state, {
    now: 100_000,
    dryRun: false,
  });
  expect(report.blocked).toBe(true);
  expect(await cache.match('/private/only')).toBeDefined();
});
test('Undo skips installed inventories until expiry, while dry runs still audit them', async () => {
  const cache = memoryCache();
  const reader = await freshWindow();
  const inventory = await savePjskInventory(cache, 'other', ['/private/a']);
  const state = installed({ story: ['/private/a'], other: inventory });
  const readData = vi.fn(() => state);
  const key = await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  await cache.delete(inventory[0]);
  const lookups = vi.spyOn(cache, 'match');
  const cleanup = (now: number, dryRun = false) =>
    reader.reclaimRemovedMedia(readData, { now, dryRun });

  expect(await cleanup(1)).toEqual({
    files: [],
    bytes: 0,
    blocked: false,
    nextExpiry: REMOVAL_RETENTION_MS,
  });
  expect(readData).not.toHaveBeenCalled();
  expect(lookups).not.toHaveBeenCalledWith(inventory[0]);
  expect((await cleanup(1, true)).blocked).toBe(true);
  expect(lookups).toHaveBeenCalledWith(inventory[0]);
  expect((await cleanup(REMOVAL_RETENTION_MS)).blocked).toBe(true);
  expect(await cache.match(key)).toBeDefined();
});

test('unknown journals block deletion and a later Undo protects shared media on retry', async () => {
  const cache = memoryCache();
  const reader = await freshWindow();
  const state = installed({
    first: ['/private/a', '/private/shared'],
    second: ['/private/shared'],
  });
  await cache.put('/private/a', new Response('a'));
  await cache.put('/private/shared', new Response('shared'));
  await retainRemovedMedia(cache, state, ['second'], 10);
  await retainRemovedMedia(cache, state, ['first'], 0);
  state.installed.first = false;
  state.installed.second = false;
  const unknown = '/__onlystory/removals/unknown.json';
  await cache.put(
    unknown,
    Response.json({ version: 2, expires: 0, files: [] }),
  );
  const cleanup = (now: number) =>
    reader.reclaimRemovedMedia(() => state, { now, dryRun: false });

  expect(await cleanup(11)).toMatchObject({
    blocked: true,
    nextExpiry: REMOVAL_RETENTION_MS,
  });
  expect((await cleanup(REMOVAL_RETENTION_MS)).blocked).toBe(true);
  expect(await cache.match('/private/a')).toBeDefined();
  await cache.delete(unknown);
  expect(await cleanup(REMOVAL_RETENTION_MS)).toEqual({
    files: ['/private/a'],
    bytes: 1,
    blocked: false,
    nextExpiry: REMOVAL_RETENTION_MS + 10,
  });
  expect(await cache.match('/private/shared')).toBeDefined();
  expect((await cleanup(REMOVAL_RETENTION_MS + 10)).files).toEqual([
    '/private/shared',
  ]);
});

test('an interrupted cleanup retains its journal and safely resumes after restart', async () => {
  const cache = memoryCache();
  const state = installed({ story: ['/private/a', '/private/b'] });
  await cache.put('/private/a', new Response('a'));
  await cache.put('/private/b', new Response('b'));
  const key = await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  const original = cache.delete.bind(cache);
  cache.delete = vi
    .fn()
    .mockImplementationOnce(original)
    .mockRejectedValueOnce(Error('disk interrupted'));
  await expect(
    reclaimRemovedMedia(() => state, { now: 100_000, dryRun: false }),
  ).rejects.toThrow('disk interrupted');
  expect(await cache.match('/private/a')).toBeUndefined();
  expect(await cancelRemoval(cache, key)).toBe(false);
  expect(await cache.match(key)).toBeDefined();
  cache.delete = original;
  const restarted = await freshWindow();
  await restarted.reclaimRemovedMedia(() => state, {
    now: 100_000,
    dryRun: false,
  });
  expect(await cache.match('/private/b')).toBeUndefined();
  expect(await cache.match(key)).toBeUndefined();
});

async function freshWindow() {
  // Node 22 has no Web Locks. Browser tests exercise actual lock contention.
  vi.stubGlobal('navigator', {
    locks: {
      request: (_name: string, _options: LockOptions, run: () => unknown) =>
        run(),
    },
  });
  vi.resetModules();
  return import('./media-reclamation');
}

test('idle cleanup scans once, then notices another window’s removal and returns to idle after Undo', async () => {
  const cache = memoryCache();
  const scans = vi.spyOn(cache, 'keys');
  const lookups = vi.spyOn(cache, 'match');
  const reader = await freshWindow();
  const state = installed({ story: ['/private/a'] });
  const cleanup = () =>
    reader.reclaimRemovedMedia(() => state, { dryRun: false });
  await cleanup();
  expect(lookups).not.toHaveBeenCalled();
  await cleanup();
  expect(lookups).toHaveBeenCalledTimes(1);
  expect(scans).toHaveBeenCalledTimes(1);

  const key = await retainRemovedMedia(cache, state, ['story']);
  expect(await cancelRemoval(cache, key)).toBe(true);
  await cleanup();
  await cleanup();
  expect(scans).toHaveBeenCalledTimes(2);

  await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  await cache.put('/private/a', new Response('a'));
  expect((await cleanup()).files).toEqual(['/private/a']);
  await cleanup();
  expect(scans).toHaveBeenCalledTimes(3);
});

test('marker read failure falls back to a scan and a failed marker delete preserves the completed report', async () => {
  const cache = memoryCache();
  const reader = await freshWindow();
  const state = installed({ story: ['/private/a'] });
  const cleanup = () =>
    reader.reclaimRemovedMedia(() => state, { dryRun: false });
  await cleanup();
  await cache.put('/private/a', new Response('a'));
  const key = await retainRemovedMedia(cache, state, ['story'], 0);
  state.installed.story = false;
  vi.spyOn(cache, 'match').mockRejectedValueOnce(Error('lookup failed'));
  const remove = cache.delete.bind(cache);
  vi.spyOn(cache, 'delete').mockImplementation(async (request) => {
    if (request === '/__onlystory/removals-pending')
      throw Error('marker retained');
    return remove(request);
  });
  expect((await cleanup()).files).toEqual(['/private/a']);
  cache.delete = remove;
  expect(await cache.match(key)).toBeUndefined();
  expect(await cache.match('/private/a')).toBeUndefined();
  const scans = vi.spyOn(cache, 'keys');
  await cleanup();
  await cleanup();
  expect(scans).toHaveBeenCalledTimes(1);
});

test('startup finds unmarked journals and keeps retrying through Undo and blocked passes', async () => {
  const cache = memoryCache();
  const reader = await freshWindow();
  const state = emptyData();
  const key = '/__onlystory/removals/legacy.json';
  await cache.put('/private/a', new Response('a'));
  await cache.put(
    key,
    Response.json({ version: 1, expires: 100, files: ['/private/a'] }),
  );
  const cleanup = (now: number) =>
    reader.reclaimRemovedMedia(() => state, { now, dryRun: false });
  expect((await cleanup(1)).nextExpiry).toBe(100);
  state.installed.unknown = true;
  expect((await cleanup(100)).blocked).toBe(true);
  expect(await cache.match(key)).toBeDefined();
  state.installed.unknown = false;
  expect((await cleanup(101)).files).toEqual(['/private/a']);
  expect(await cache.match(key)).toBeUndefined();
});

test('an interrupted journal write leaves a harmless marker that clears on the next scan', async () => {
  const cache = memoryCache();
  const reader = await freshWindow();
  const state = installed({ story: ['/private/a'] });
  await cache.put('/private/a', new Response('a'));
  const cleanup = () =>
    reader.reclaimRemovedMedia(() => state, { dryRun: false });
  await cleanup();
  const scans = vi.spyOn(cache, 'keys');
  const put = cache.put.bind(cache);
  vi.spyOn(cache, 'put')
    .mockImplementationOnce(put)
    .mockRejectedValueOnce(Error('disk interrupted'));
  await expect(retainRemovedMedia(cache, state, ['story'], 0)).rejects.toThrow(
    'disk interrupted',
  );
  await cleanup();
  await cleanup();
  expect(scans).toHaveBeenCalledTimes(1);
  expect(await cache.match('/private/a')).toBeDefined();
});

test('without Web Locks every cleanup checks for unmarked journals', async () => {
  const cache = memoryCache();
  vi.stubGlobal('navigator', {});
  const scans = vi.spyOn(cache, 'keys');
  await reclaimRemovedMedia(emptyData, { dryRun: false });
  await reclaimRemovedMedia(emptyData, { dryRun: false });
  expect(scans).toHaveBeenCalledTimes(2);
});
