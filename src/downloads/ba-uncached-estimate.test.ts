import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, test, vi } from 'vitest';
import { baEstimateIndex } from './ba/estimate-index';
import { baDownloads, loadBaRecipe, type BaRecipe } from './ba-catalog';
import { requiredBaInputs, sha256 } from './ba/output-cache.mjs';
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
      item.inputs.map((id) => [sources[id].sha256, baEstimateIndex.sizes[id]]),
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
  ['another cache version', async () => ['onlystory.ba-output.v2']],
  ['incomplete listing', async () => Array<string>(1)],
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

test('same-size input substitutions cannot collapse two different originals', async () => {
  const prologue = baDownloads.find((item) => item.id === BA_IMPORT_ID)!;
  const recipe: BaRecipe = JSON.parse(
    gunzipSync(packed(prologue.recipe)).toString(),
  );
  const pair = recipe.inputs.find((a) =>
    recipe.inputs.some((b) => a.bytes === b.bytes && a.sha256 !== b.sha256),
  )!;
  const other = recipe.inputs.find(
    (b) => b.bytes === pair.bytes && b.sha256 !== pair.sha256,
  )!;
  const original = prologue.inputs;
  const open = storage(async () => []);
  try {
    prologue.inputs = original.map((id) => (id === pair.id ? other.id : id));
    await expect(
      estimateDownloads([recipe.episode], signal),
    ).resolves.toMatchObject({
      files: new Set(recipe.inputs.map((input) => input.sha256)).size,
      bytes: prologue.downloadBytes,
    });
    expect(open).toHaveBeenCalledWith('onlystory.ba-output.v1');
  } finally {
    prologue.inputs = original;
  }
});

test('stale index sizes still trigger verification when their errors cancel out', async () => {
  storage(async () => []);
  const fetch = vi.fn(async () => new Response(packed(entry.recipe)));
  vi.stubGlobal('fetch', fetch);
  const [a, b] = entry.inputs;
  const { sizes } = baEstimateIndex;
  const original = [sizes[a]!, sizes[b]!];
  try {
    sizes[a] = original[0] + 1;
    sizes[b] = original[1] - 1;
    await expect(estimateDownloads([episode], signal)).resolves.toMatchObject({
      bytes: entry.downloadBytes,
    });
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    [sizes[a], sizes[b]] = original;
  }
});

test('a stale recipe digest must still fail verification', async () => {
  storage(async () => []);
  vi.stubGlobal('fetch', async () => new Response(packed(entry.recipe)));
  const original = entry.sha256;
  try {
    entry.sha256 = '0'.repeat(64);
    await expect(estimateDownloads([episode], signal)).rejects.toThrow(
      'failed verification',
    );
  } finally {
    entry.sha256 = original;
  }
});

test('partial database and output caches only reuse verified originals across the whole selection', async () => {
  const [first, second] = baDownloads
    .filter((item) => item.id !== BA_IMPORT_ID)
    .slice(0, 2)
    .map(
      (item) =>
        JSON.parse(gunzipSync(packed(item.recipe)).toString()) as Pick<
          BaRecipe,
          'episode' | 'group'
        > & {
          outputs: { input: number; url: string }[];
          source: { input: number };
          localization: { input: number };
        },
    );
  const shared = first.outputs.find((output) =>
    second.outputs.some(
      (other) => other.url === output.url && other.input === output.input,
    ),
  )!;
  const data = new TextEncoder().encode('{}');
  const hash = await sha256(data);
  let corrupt = false;
  vi.stubGlobal('caches', {
    keys: async () => [
      'onlystory.media.v1',
      'onlystory.ba-output.v1',
      'onlystory.ba-source.v1',
    ],
    open: async (name: string) => ({
      put: async () => {},
      match: async (key: string) => {
        if (
          name === 'onlystory.ba-source.v1' &&
          (key.endsWith('/characters') || key.endsWith('/' + first.group))
        )
          return new Response(data, {
            headers: { 'X-Onlystory-SHA256': hash },
          });
        if (name === 'onlystory.ba-output.v1')
          return Response.json({ sha256: hash, bytes: data.length });
        if (name === 'onlystory.media.v1' && key === shared.url)
          return new Response(corrupt ? '[]' : data);
      },
    }),
  });
  vi.stubGlobal('fetch', async (name: string) => new Response(packed(name)));
  const media = sources[shared.input].bytes;
  const databases =
    sources[first.source.input].bytes + sources[first.localization.input].bytes;
  await expect(
    estimateDownloads([first.episode], signal),
  ).resolves.toMatchObject({ reusedBytes: databases + media });
  const both = [first.episode, second.episode];
  await expect(estimateDownloads(both, signal)).resolves.toMatchObject({
    reusedBytes: media,
  });
  corrupt = true;
  await expect(estimateDownloads(both, signal)).resolves.toMatchObject({
    reusedBytes: 0,
  });
});

test('mixed live and pinned selections retain unknown files and the original recipe path', async () => {
  storage(async () => []);
  const fetch = vi.fn(async () => new Response(packed(entry.recipe)));
  vi.stubGlobal('fetch', fetch);
  const live = { ...episode, id: 'live', acquisition: 'ba-live-v1' as const };
  await expect(
    estimateDownloads([episode, live], signal),
  ).resolves.toMatchObject({
    bytes: entry.downloadBytes,
    unknownFiles: 1,
    files: entry.inputs.length + 1,
  });
  expect(fetch).toHaveBeenCalledOnce();
});
