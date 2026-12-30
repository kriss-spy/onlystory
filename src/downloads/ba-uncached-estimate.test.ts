import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, test, vi } from 'vitest';
import { baEstimateIndex } from './ba/estimate-index';
import { baDownloads, loadBaRecipe, type BaRecipe } from './ba-catalog';
import { requiredBaInputs } from './ba/output-cache.mjs';
import sources from './ba/sources.json';
import { estimateDownloads } from './estimate';
import { BA_IMPORT_ID } from './providers';

vi.mock('./ba-recipe-urls', () => ({
  default: Object.fromEntries(
    baDownloads.map(({ recipe }) => ['./ba/recipes/' + recipe, recipe]),
  ),
}));

const signal = new AbortController().signal;
const entry = baDownloads.find((item) => item.id !== BA_IMPORT_ID)!;
const packed = (recipe: string) =>
  readFileSync(new URL('./ba/recipes/' + recipe, import.meta.url));

const episode = (
  JSON.parse(gunzipSync(packed(entry.recipe)).toString()) as BaRecipe
).episode;

function storage(keys: (() => Promise<string[]>) | undefined) {
  const open = vi.fn(async (_name: string) => ({
    match: async () => undefined,
    put: async () => {},
  }));
  vi.stubGlobal('caches', { keys, open });
  return open;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test('catalog identities and sizes match all required originals with empty caches', async () => {
  storage(undefined);
  const originals = new Map<string, number>();
  const bundledEpisodes = [];
  const estimate = { signal, checks: new Map() };
  for (const item of baDownloads) {
    const recipe: BaRecipe = JSON.parse(
      gunzipSync(packed(item.recipe)).toString(),
    );
    bundledEpisodes.push(recipe.episode);
    const required = await requiredBaInputs(recipe, estimate);
    expect(required.map((input) => input.id)).toEqual(item.inputs);
    expect(required.map(({ sha256, bytes }) => [sha256, bytes])).toEqual(
      item.inputs.map((id) => {
        const [identity, bytes] = baEstimateIndex.inputs[id]!;
        return [sources[identity].sha256, bytes];
      }),
    );
    for (const input of required) originals.set(input.sha256, input.bytes);
  }
  const open = storage(async () => ['onlystory.media.v1']);
  const fetch = vi.fn(async () => {
    throw new TypeError('Connection dropped');
  });
  vi.stubGlobal('fetch', fetch);
  await expect(
    estimateDownloads([...bundledEpisodes, episode], signal),
  ).resolves.toEqual({
    bytes: [...originals.values()].reduce((a, b) => a + b, 0),
    files: originals.size,
    reusedBytes: 0,
    unknownFiles: 0,
    originals: true,
  });
  expect(open).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}, 60_000);

test.each([
  ['output cache', async () => ['onlystory.ba-output.v1']],
  ['source cache', async () => ['onlystory.ba-source.v1']],
  ['missing keys API', undefined],
  [
    'inaccessible storage',
    async () => {
      throw Error('denied');
    },
  ],
] as const)('uses the verified recipe for %s', async (_, keys) => {
  const open = storage(keys);
  const fetch = vi.fn(async () => new Response(packed(entry.recipe)));
  vi.stubGlobal('fetch', fetch);
  await expect(estimateDownloads([episode], signal)).resolves.toMatchObject({
    bytes: entry.downloadBytes,
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith('onlystory.ba-output.v1');
  expect(open).toHaveBeenCalledWith('onlystory.ba-source.v1');
});

test('stale URLs and inconsistent input totals fall back to verified recipes', async () => {
  storage(async () => []);
  const fetch = vi.fn(async () => new Response(packed(entry.recipe)));
  vi.stubGlobal('fetch', fetch);
  const stale = {
    ...episode,
    content: { ...episode.content!, sceneUrl: '/old' },
  };
  await expect(estimateDownloads([stale], signal)).rejects.toThrow(
    'do not match',
  );
  const original = entry.downloadBytes;
  try {
    entry.downloadBytes++;
    await expect(estimateDownloads([episode], signal)).resolves.toMatchObject({
      bytes: original,
    });
  } finally {
    entry.downloadBytes = original;
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('aborting during cache discovery stops before any recipe work', async () => {
  const controller = new AbortController();
  const open = storage(async () => {
    controller.abort();
    return [];
  });
  await expect(
    estimateDownloads([episode], controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(open).not.toHaveBeenCalled();
});

test('a cold estimate avoids a stalled connection and leaves download integrity checks intact', async () => {
  storage(async () => []);
  const fetch = vi.fn(async () => new Promise<Response>(() => {}));
  vi.stubGlobal('fetch', fetch);
  await expect(
    estimateDownloads([episode, episode], signal),
  ).resolves.toMatchObject({
    bytes: entry.downloadBytes,
    files: entry.inputs.length,
  });
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(new Response('truncated'));
  await expect(loadBaRecipe(episode, signal)).rejects.toThrow(
    'failed verification',
  );
});

test('rechecks storage after a download starts and propagates a dropped recipe fetch', async () => {
  const names: string[] = [];
  storage(async () => names);
  const fetch = vi.fn(async () => {
    throw new TypeError('Connection dropped');
  });
  vi.stubGlobal('fetch', fetch);
  await expect(estimateDownloads([episode], signal)).resolves.toMatchObject({
    bytes: entry.downloadBytes,
  });
  names.push('onlystory.ba-source.v1');
  await expect(estimateDownloads([episode], signal)).rejects.toThrow(
    'Connection dropped',
  );
  expect(fetch).toHaveBeenCalledOnce();
});
