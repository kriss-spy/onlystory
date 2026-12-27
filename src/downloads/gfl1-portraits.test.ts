import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { episodes } from '../fixtures';
import {
  clearGfl1SessionCaches,
  downloadDynamicGfl1Chapter,
} from './gfl1-live';

const cast = Array.from({ length: 8 }, (_, i) => 'Actor' + i);
const bundleBytes = 16 * 1024 * 1024;

const { load, decode } = vi.hoisted(() => ({
  load: vi.fn(() => ({
    // Unity order differs from script order. The middle expression is absent.
    objects: ['Beta', 'Alpha', ...cast].map((imageName, i) => ({
      type: 114,
      read: () => ({
        imageName,
        picAlpha: [{ m_PathID: i === 0 ? 1n : 2n }, {}, { m_PathID: 3n }],
      }),
    })),
    assets: () =>
      [1, 2, 3].map((id) => ({
        pathId: BigInt(id),
        name: 'texture' + id,
        reader: { read: () => ({ imageData: Uint8Array.of(id) }) },
      })),
  })),
  decode: vi.fn(
    async ({ texture }: { texture: { imageData: Uint8Array } }) => ({
      png: texture.imageData,
      sha256: String(texture.imageData[0]).repeat(64),
    }),
  ),
}));
vi.mock('unity-asset-reader', () => ({ load }));
vi.mock('./ba/worker-pool', () => ({
  getBaWorkerPool: () => ({ runTask: decode }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => {
  clearGfl1SessionCaches();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function slowRead() {
  let resolve!: (data: Uint8Array<ArrayBuffer>) => void;
  const promise = new Promise<Uint8Array<ArrayBuffer>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const story = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1-portraits',
  };
  const files = new Map<string, Response>();
  const match = vi.fn(async (url: string) => files.get(url)?.clone());
  const cache = {
    match,
    put: async (url: string, response: Response) => {
      files.set(url, response);
    },
  } as unknown as Cache;
  const bundle = {
    assetBundleName: 'avgpicprefabs_test',
    assetAllRes: [{ resName: 'alpha.prefab' }, { resName: 'beta.prefab' }],
    resname: 'shared',
    fileHashs: ['a'.repeat(40)],
    sizeCompress: 1,
  };
  const bundles = [
    bundle,
    ...cast.map((name) => ({
      ...bundle,
      resname: name,
      assetBundleName: 'avgpicprefabs_' + name,
      assetAllRes: [{ resName: name + '.prefab' }],
      sizeCompress: bundleBytes,
    })),
  ];
  const read = vi.fn(async () => Uint8Array.of(1));
  const progress: number[] = [];
  const run = (
    actors = 'Alpha(2);Beta(0);Alpha(0)',
    signal = new AbortController().signal,
    browser = false,
  ) =>
    downloadDynamicGfl1Chapter(
      story,
      cache,
      signal,
      (p) => progress.push(p.fraction),
      {
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('.json'))
            return Response.json({ BaseAssetBundles: bundles });
          if (url.endsWith('.ab')) return new Response(await read());
          return new Response(
            url.endsWith('profiles.txt') ? 'black' : actors + '||:Line',
          );
        },
        readCatalogAsset: browser ? undefined : read,
      },
    );
  return { run, read, files, match, progress };
}

it('replays complete desktop requests in Unity order, preserving sparse expression indices and progress', async () => {
  const { run, read, files, progress } = fixture();
  const cold = await run();
  const program = await files.get(cold.at(-1)!)!.clone().text();
  expect(cold.slice(0, -1)).toEqual(
    [1, 2, 3].map(
      (id) => '/private/gfl1/images/' + String(id).repeat(20) + '.png',
    ),
  );
  await vi.advanceTimersByTimeAsync(35_000);
  progress.length = 0;
  expect(await run()).toEqual(cold);
  expect(await files.get(cold.at(-1)!)!.clone().text()).toBe(program);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.at(-1)).toBe(1);
  expect(await run('Alpha(0);Beta(0);Alpha(2)')).toEqual(cold);
  expect(read).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
  expect(decode).toHaveBeenCalledTimes(3);

  expect(await run('Alpha(0)')).toEqual([cold[1], cold[3]]);
  expect(read).toHaveBeenCalledTimes(2);
  clearGfl1SessionCaches();
  expect(await run()).toEqual(cold);
  expect(read).toHaveBeenCalledTimes(3);
  expect(decode).toHaveBeenCalledTimes(6);
});

it('repairs missing and invalid images and falls back after a rejected lookup', async () => {
  const { run, read, match, files } = fixture();
  const cold = await run();
  files.delete(cold[2]);
  await vi.advanceTimersByTimeAsync(35_000);
  expect(await run()).toEqual(cold);
  expect(read).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledTimes(4);
  files.set(cold[1], new Response('corrupt'));
  expect(await run()).toEqual(cold);
  expect(files.get(cold[1])!.headers.get('content-type')).toBe('image/png');
  expect(decode).toHaveBeenCalledTimes(5);
  match.mockRejectedValueOnce(new Error('cache unavailable'));
  expect(await run()).toEqual(cold);
  expect(load).toHaveBeenCalledTimes(4);
});

it('never publishes partial requests or failed decodes', async () => {
  const { run } = fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await run('Alpha(0);Alpha(1)');
  await run('Alpha(0);Alpha(1)');
  decode.mockRejectedValueOnce(new Error('bad texture'));
  expect(await run()).toHaveLength(1);
  expect(await run()).toHaveLength(4);
  expect(await run()).toHaveLength(4);
  expect(load).toHaveBeenCalledTimes(4);
});

it('allows cancellation during a stalled hit without reading a bundle or publishing a chapter', async () => {
  const { run, match, files, read } = fixture();
  const cold = await run();
  files.delete(cold.at(-1)!);
  const controller = new AbortController();
  match.mockImplementationOnce(() => new Promise(() => {}));
  const pending = run(undefined, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(files.has(cold.at(-1)!)).toBe(false);
  expect(read).toHaveBeenCalledOnce();
});

it('shares a slow read across chapters when one cancels, keeping bytes until the last chapter is idle', async () => {
  const { run, read } = fixture();
  const controller = new AbortController();
  const slow = slowRead();
  read.mockReturnValueOnce(slow.promise);
  const first = run(undefined, controller.signal);
  const second = run();
  await vi.advanceTimersByTimeAsync(35_000);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  slow.resolve(Uint8Array.of(1));
  await second;
  await vi.advanceTimersByTimeAsync(29_000);
  await run('Beta(0)');
  await vi.advanceTimersByTimeAsync(2_000);
  await run('Alpha(0)');
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_000);
  await run('Beta(2)');
  expect(read).toHaveBeenCalledTimes(2);
});

it('discards an abandoned desktop read even when it finishes after idle', async () => {
  const { run, read } = fixture();
  const controller = new AbortController();
  const slow = slowRead();
  read.mockReturnValueOnce(slow.promise);
  const pending = run(undefined, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledOnce();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(35_000);
  slow.resolve(Uint8Array.of(1));
  await vi.advanceTimersByTimeAsync(0);
  await run();
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps browser bundles across idle even when desktop portraits expire', async () => {
  const { run, read } = fixture();
  await run('Alpha(0)', undefined, true);
  await run('Alpha(0)');
  await vi.advanceTimersByTimeAsync(35_000);
  await run('Alpha(2)', undefined, true);
  expect(read).toHaveBeenCalledTimes(2);
  await run('Alpha(2)');
  expect(read).toHaveBeenCalledTimes(3);
});

it('retries interrupted transfers and invalid Unity data without waiting for idle', async () => {
  const { run, read } = fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  read.mockRejectedValueOnce(new Error('interrupted'));
  load.mockImplementationOnce(() => {
    throw new Error('invalid bundle');
  });
  expect(await run()).toHaveLength(1);
  expect(await run()).toHaveLength(1);
  expect(await run()).toHaveLength(4);
  expect(await run()).toHaveLength(4);
  expect(read).toHaveBeenCalledTimes(3);
  expect(load).toHaveBeenCalledTimes(2);
});

it('does not repopulate a reset session when a previous read completes late', async () => {
  const { run, read } = fixture();
  const slow = slowRead();
  read.mockReturnValueOnce(slow.promise);
  const previous = run();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledOnce();
  clearGfl1SessionCaches();
  slow.resolve(Uint8Array.of(1));
  await previous;
  await run();
  expect(read).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledTimes(6);
});

it('keeps new expressions warm until overflow, then drops the oldest desktop bytes first', async () => {
  const { run, read } = fixture();
  // Share one synthetic buffer across the eight 16 MiB cache entries.
  read.mockResolvedValue(new Uint8Array(bundleBytes));
  const seven = cast.slice(0, 7);
  await run(seven.map((name) => name + '(0)').join(';'));
  await run(seven.map((name) => name + '(2)').join(';'));
  expect(read).toHaveBeenCalledTimes(7);

  await run('Actor7(0)');
  expect(read).toHaveBeenCalledTimes(8);
  // All complete resolutions survive. The newest six still have raw bytes
  // for a previously unseen combination of expressions.
  await run('Actor0(0);Actor1(0);Actor2(0);Actor2(2);Actor7(2)');
  expect(read).toHaveBeenCalledTimes(8);
  await run('Actor1(0);Actor1(2)');
  expect(read).toHaveBeenCalledTimes(9);
});

it('keeps a full cache intact when the next desktop read rejects or finishes after cancellation', async () => {
  const { run, read } = fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const bytes = new Uint8Array(bundleBytes);
  read.mockResolvedValue(bytes);
  const seven = cast.slice(0, 7);
  await run(seven.map((name) => name + '(0)').join(';'));
  read.mockRejectedValueOnce(new Error('read failed'));
  expect(await run('Actor7(0)')).toHaveLength(1);

  const controller = new AbortController();
  const slow = slowRead();
  read.mockReturnValueOnce(slow.promise);
  const pending = run('Actor7(0)', controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(9);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  slow.resolve(bytes);
  await vi.advanceTimersByTimeAsync(0);
  await run(seven.map((name) => name + '(2)').join(';'));
  expect(read).toHaveBeenCalledTimes(9);
});
