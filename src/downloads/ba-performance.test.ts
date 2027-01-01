import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { unzlibSync } from 'fflate';
import {
  crc32,
  encodePng,
  encodePngFallback,
  hasZeroAlphaColor,
} from './ba/png.mjs';
import { BaWorkerPool, type WorkerLike } from './ba/worker-pool';
import * as baCatalog from './ba-catalog';
import { downloadBaInputs } from './ba/transfers';
import { run as runBaWorker } from './ba/worker.mjs';
import {
  getBaWorkerPool,
  importBaChapter,
  selectedOriginals,
  resetBaWorkerPool,
  BA_DOWNLOAD_CONCURRENCY,
  BA_PIPELINE_CHAPTERS,
} from './ba';
import type { Episode } from '../model';

function sha256Hex(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function decodePngChunks(png: Uint8Array) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  expect(Array.from(png.subarray(0, 8))).toEqual(sig);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: { type: string; data: Uint8Array; crcOk: boolean }[] = [];
  let at = 8;
  while (at < png.byteLength) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    const storedCrc = view.getUint32(at + 8 + length);
    const computedCrc = crc32(png, at + 4, at + 8 + length);
    chunks.push({ type, data, crcOk: storedCrc === computedCrc });
    at += 12 + length;
  }
  return chunks;
}

function createCachesMock() {
  const stores = new Map<string, Map<string, Response>>();
  const createdNames: string[] = [];
  const putCounts = new Map<string, number>();
  const mock = {
    async open(name: string) {
      if (!stores.has(name)) {
        stores.set(name, new Map());
        createdNames.push(name);
      }
      const store = stores.get(name)!;
      return {
        async put(key: string | Request, value: Response) {
          const url = typeof key === 'string' ? key : key.url;
          putCounts.set(url, (putCounts.get(url) ?? 0) + 1);
          store.set(url, value.clone());
        },
        async match(key: string | Request) {
          const url = typeof key === 'string' ? key : key.url;
          return store.get(url)?.clone();
        },
        async delete(key: string | Request) {
          const url = typeof key === 'string' ? key : key.url;
          return store.delete(url);
        },
        async keys() {
          return [...store.keys()].map(
            (url) => new Request(new URL(url, 'http://localhost')),
          );
        },
      };
    },
    async delete(name: string) {
      return stores.delete(name);
    },
    async keys() {
      return [...stores.keys()];
    },
  };
  return { stores, createdNames, putCounts, mock };
}

function makeMinimalBaRecipe(
  group: number,
  overrides: Record<string, any> = {},
) {
  const story = {
    GroupId: group,
    content: [
      {
        GroupId: group,
        SelectionGroup: 0,
        BGMId: 0,
        Sound: null,
        Transition: 0,
        BGName: 0,
        BGEffect: 0,
        PopupFileName: null,
        ScriptKr: '',
        TextJp: 'こんにちは',
        VoiceId: 0,
      },
    ],
  };
  const characters = { DataList: [] };
  const storyBytes = new TextEncoder().encode(JSON.stringify(story));
  const charBytes = new TextEncoder().encode(JSON.stringify(characters));
  const copyBytes = new TextEncoder().encode(`audio-data-${group}`);
  const storySha = sha256Hex(storyBytes);
  const charSha = sha256Hex(charBytes);
  const copySha = sha256Hex(copyBytes);
  const copyUrl = `/private/ba-jp/${group}/media/voice.ogg`;
  const recipe = {
    version: 1,
    group,
    story: 1,
    characters: 2,
    episode: {
      id: `ba-jp-${group}`,
      game: 'ba',
      title: `Chapter ${group}`,
      story: 'Test',
      category: 'Event',
      order: 1,
      description: 'Test chapter',
      date: '2026-01-01',
      minutes: 1,
      availability: 'available',
      capabilities: [],
      origin: 'game',
      nodes: [],
      assets: [copyUrl],
      content: {
        url: `/private/ba-jp/${group}/chapter.json`,
        sceneUrl: `/private/ba-jp/${group}/scene.json`,
        count: 1,
        format: 'ba-text-v1',
      },
    } as Episode,
    inputs: [
      {
        id: 1,
        filename: 'source.json',
        url: 'https://example.test/source.json',
        bytes: storyBytes.byteLength,
        sha256: storySha,
      },
      {
        id: 2,
        filename: 'characters.json',
        url: 'https://example.test/characters.json',
        bytes: charBytes.byteLength,
        sha256: charSha,
      },
      {
        id: 3,
        filename: 'voice.ogg',
        url: 'https://example.test/voice.ogg',
        bytes: copyBytes.byteLength,
        sha256: copySha,
      },
    ],
    outputs: [
      {
        kind: 'copy',
        input: 3,
        url: copyUrl,
        sha256: copySha,
      },
    ],
    assets: {
      version: 1,
      region: 'JP',
      backgrounds: {},
      bgm: {},
      sfx: {},
      voices: {},
      characters: {},
      popups: {},
      files: [],
    },
    ...overrides,
  };
  return { recipe, storyBytes, charBytes, copyBytes, copyUrl };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetBaWorkerPool();
});

describe('fast BA PNG encoder', () => {
  it('computes standard IEEE CRC32 accurately via lookup table', () => {
    const sample = new TextEncoder().encode('123456789');
    expect(crc32(sample)).toBe(0xcbf43926);
  });

  it('produces valid RGBA PNGs in fallback mode with exact lossless pixel round-trip', () => {
    const width = 16;
    const height = 8;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = (i * 3) & 255;
      rgba[i + 1] = (i * 7) & 255;
      rgba[i + 2] = (i * 11) & 255;
      rgba[i + 3] = i % 16 === 0 ? 0 : 255;
    }
    const png = encodePngFallback(rgba, width, height);
    const chunks = decodePngChunks(png);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks.every((c) => c.crcOk)).toBe(true);

    const ihdr = new DataView(
      chunks[0].data.buffer,
      chunks[0].data.byteOffset,
      chunks[0].data.byteLength,
    );
    expect(ihdr.getUint32(0)).toBe(width);
    expect(ihdr.getUint32(4)).toBe(height);
    expect(chunks[0].data[8]).toBe(8);
    expect(chunks[0].data[9]).toBe(6);

    const raw = unzlibSync(chunks[1].data);
    const stride = width * 4;
    const decoded = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      expect(raw[y * (stride + 1)]).toBe(0);
      decoded.set(
        raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
        y * stride,
      );
    }
    expect(decoded).toEqual(rgba);
  });

  it('uses OffscreenCanvas fast path when available and falls back for additive PMA pixels', async () => {
    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42]);
    const convertSpy = vi.fn(
      async (_options?: { type?: string }) => new Blob([fakePng]),
    );
    const putImageDataSpy = vi.fn();
    class FakeImageData {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    }
    class FakeOffscreenCanvas {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return { putImageData: putImageDataSpy };
      }
      convertToBlob(options?: { type?: string }) {
        return convertSpy(options);
      }
    }
    vi.stubGlobal('ImageData', FakeImageData);
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);

    // Opaque/normal straight-alpha pixels -> OffscreenCanvas fast path.
    const normal = new Uint8Array([255, 100, 50, 255, 0, 0, 0, 0]);
    expect(hasZeroAlphaColor(normal)).toBe(false);
    const fast = await encodePng(normal, 2, 1);
    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(putImageDataSpy).toHaveBeenCalledTimes(1);
    expect(fast).toEqual(fakePng);

    // Additive PMA pixel (alpha === 0 with non-zero RGB) -> lossless JS fallback!
    const additive = new Uint8Array([200, 150, 100, 0, 10, 20, 30, 255]);
    expect(hasZeroAlphaColor(additive)).toBe(true);
    const lossless = await encodePng(additive, 2, 1);
    expect(convertSpy).toHaveBeenCalledTimes(1); // Not called again
    const chunks = decodePngChunks(lossless);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks.every((c) => c.crcOk)).toBe(true);
  });
});

describe('persistent BA worker pool', () => {
  it('drains multiple waiting chapters one at a time on a single worker', async () => {
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate: vi.fn(),
      postMessage({ jobId, chapterId }: { jobId: string; chapterId: number }) {
        queueMicrotask(() =>
          worker.onmessage?.({
            data: { type: 'complete', jobId, result: chapterId },
          }),
        );
      },
    };
    const pool = new BaWorkerPool({
      maxWorkers: 1,
      idleMs: 0,
      createWorker: () => worker,
    });
    const batch = [1, 2, 3].map((chapterId) =>
      pool.runChapter(
        { chapterId },
        [],
        { onProgress: vi.fn(), onConvert: vi.fn() },
        new AbortController().signal,
      ),
    );
    expect(await Promise.all(batch)).toEqual([1, 2, 3]);
    expect(pool.stats.active).toBe(0);
    pool.dispose();
  });

  it('evicts a stalled importer after inactivity and lets the next chapter run', async () => {
    vi.useFakeTimers();
    const workers: WorkerLike[] = [];
    const pool = new BaWorkerPool({
      maxWorkers: 1,
      idleMs: 0,
      chapterInactivityMs: 100,
      createWorker: () => {
        const worker = {
          onmessage: null,
          onerror: null,
          terminate: vi.fn(),
          postMessage: vi.fn(),
        };
        workers.push(worker);
        return worker;
      },
    });
    const run = () =>
      pool.runChapter(
        {},
        [],
        { onProgress: vi.fn(), onConvert: vi.fn() },
        new AbortController().signal,
      );
    try {
      const first = expect(run()).rejects.toThrow('stopped responding');
      await vi.advanceTimersByTimeAsync(90);
      workers[0].onmessage?.({ data: { type: 'progress', done: 1, total: 2 } });
      await vi.advanceTimersByTimeAsync(90);
      expect(workers[0].terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10);
      await first;
      expect(workers[0].terminate).toHaveBeenCalledOnce();
      const retry = run();
      await vi.advanceTimersByTimeAsync(0);
      workers[1].onmessage?.({
        data: { type: 'complete', result: 'installed' },
      });
      expect(await retry).toBe('installed');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses persistent workers across chapters and parallelizes texture tasks', async () => {
    let inFlight = 0;
    let peak = 0;
    const created: WorkerLike[] = [];

    const pool = new BaWorkerPool({
      maxWorkers: 3,
      idleMs: 0,
      createWorker: () => {
        const w: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate: vi.fn(),
          postMessage(msg: any) {
            if (msg.type === 'run') {
              queueMicrotask(() => {
                w.onmessage?.({
                  data: {
                    type: 'complete',
                    jobId: msg.jobId,
                    result: { installationFiles: [`/done/${msg.chapterId}`] },
                  },
                });
              });
            } else if (msg.type === 'encode-texture') {
              inFlight++;
              peak = Math.max(peak, inFlight);
              setTimeout(() => {
                inFlight--;
                const png = encodePngFallback(msg.rgba, msg.width, msg.height);
                w.onmessage?.({
                  data: {
                    type: 'task-complete',
                    jobId: msg.jobId,
                    result: { png, sha256: sha256Hex(png) },
                  },
                });
              }, 15);
            }
          },
        };
        created.push(w);
        return w;
      },
    });

    try {
      // Sequential chapters reuse the exact same warm worker!
      for (let i = 0; i < 3; i++) {
        const res = await pool.runChapter(
          { chapterId: i },
          [],
          {
            onProgress: () => {},
            onConvert: async () => new Uint8Array(),
          },
          new AbortController().signal,
        );
        expect(res.installationFiles).toEqual([`/done/${i}`]);
      }
      expect(pool.stats.spawned).toBe(1);
      expect(pool.stats.idle).toBe(1);

      // Parallel texture encoding fans out across all 3 workers in the pool!
      const rgba = new Uint8Array(4 * 4 * 4).fill(180);
      const tasks = Array.from({ length: 6 }, () =>
        pool.runTask({
          type: 'encode-texture',
          rgba: rgba.slice(),
          width: 4,
          height: 4,
        }),
      );
      const results = await Promise.all(tasks);
      expect(results).toHaveLength(6);
      expect(peak).toBe(3);
      expect(pool.stats.spawned).toBe(3);
      expect(pool.stats.idle).toBe(3);
    } finally {
      pool.dispose();
    }
  });

  it('recovers cleanly from a worker crash and rolls back written keys on abort', async () => {
    const { stores, mock } = createCachesMock();
    vi.stubGlobal('caches', mock);
    let workerIndex = 0;

    const pool = new BaWorkerPool({
      maxWorkers: 2,
      idleMs: 0,
      createWorker: () => {
        const id = ++workerIndex;
        const w: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate: vi.fn(),
          postMessage(msg: any) {
            if (id === 1) {
              queueMicrotask(() =>
                w.onerror?.({ message: 'Simulated WASM trap' }),
              );
            } else if (id === 2 && msg.mode === 'abort-test') {
              queueMicrotask(async () => {
                const media = await caches.open('onlystory.media.v1');
                await media.put(
                  '/private/ba-jp/999/partial.png',
                  new Response('x'),
                );
                w.onmessage?.({
                  data: {
                    type: 'written',
                    jobId: msg.jobId,
                    url: '/private/ba-jp/999/partial.png',
                  },
                });
              });
            } else {
              queueMicrotask(() =>
                w.onmessage?.({
                  data: {
                    type: 'complete',
                    jobId: msg.jobId,
                    result: { ok: true },
                  },
                }),
              );
            }
          },
        };
        return w;
      },
    });

    try {
      // First worker crashes -> rejected and evicted.
      await expect(
        pool.runChapter(
          {},
          [],
          { onProgress: () => {}, onConvert: async () => new Uint8Array() },
          new AbortController().signal,
        ),
      ).rejects.toThrow('Simulated WASM trap');

      // Second worker writes a partial key, then chapter is aborted -> rolled back!
      const abort = new AbortController();
      const writtenPromise = new Promise<void>((resolve) => {
        const job = pool.runChapter(
          { mode: 'abort-test' },
          [],
          {
            onProgress: () => {},
            onConvert: async () => new Uint8Array(),
            onWritten: () => resolve(),
          },
          abort.signal,
        );
        void job.catch(() => {});
      });
      await writtenPromise;
      expect(
        stores.get('onlystory.media.v1')?.has('/private/ba-jp/999/partial.png'),
      ).toBe(true);
      abort.abort();
      await vi.waitFor(() =>
        expect(
          stores
            .get('onlystory.media.v1')
            ?.has('/private/ba-jp/999/partial.png'),
        ).toBe(false),
      );

      // Third job spawns a healthy replacement worker and succeeds.
      const recovered = await pool.runChapter(
        {},
        [],
        { onProgress: () => {}, onConvert: async () => new Uint8Array() },
        new AbortController().signal,
      );
      expect(recovered).toEqual({ ok: true });
    } finally {
      pool.dispose();
    }
  });
});

describe('pinned BA original selection', () => {
  it('reads unrelated file sizes once per preview, regardless of recipe length', () => {
    const { recipe } = makeMinimalBaRecipe(9010);
    const unrelated = new File([], 'unrelated');
    const size = vi.spyOn(unrelated, 'size', 'get');
    const files = [
      unrelated,
      ...Array.from({ length: 64 }, (_, i) => new File([], String(i))),
    ];
    expect(selectedOriginals(files, recipe)).toEqual([]);
    expect(size).toHaveBeenCalledOnce();
  });

  it.each([0, 64])('keeps exact matching with %i unrelated files', (count) => {
    const { recipe, storyBytes, charBytes, copyBytes } =
      makeMinimalBaRecipe(9010);
    recipe.inputs[2].url = 'https://example.test/voice%20JP.ogg?version=1';
    const files = Array.from(
      { length: count },
      (_, i) => new File([], String(i)),
    );
    files.push(
      new File([copyBytes], 'voice JP (12).ogg'),
      new File([charBytes], 'Characters.json'),
      new File([charBytes], 'characters (1) (2).json'),
      new File([storyBytes], 'source (1).json'),
      new File([charBytes, '!'], 'characters.json'),
    );
    expect(selectedOriginals(files, recipe)).toEqual([
      recipe.inputs[0],
      recipe.inputs[2],
    ]);
    files[files.length - 1] = new File([charBytes], 'characters.json');
    expect(selectedOriginals(files, recipe)).toEqual(recipe.inputs);
    files.pop();
    expect(selectedOriginals(files, recipe)).toHaveLength(2);
  });

  it('uses the first matching File in the current selection, including aliases', async () => {
    vi.stubGlobal('caches', createCachesMock().mock);
    vi.stubGlobal('navigator', {});
    const { recipe, storyBytes, charBytes, copyBytes } =
      makeMinimalBaRecipe(9011);
    vi.spyOn(baCatalog, 'loadBaRecipe').mockResolvedValue(recipe);
    const extract = vi
      .spyOn(getBaWorkerPool(), 'runChapter')
      .mockResolvedValue({ installationFiles: [] });
    const first = new File([storyBytes], 'source.json');
    const second = new File([storyBytes], 'source.json');
    const voice = new File([copyBytes], 'voice.ogg');
    const files = [
      first,
      second,
      new File([charBytes], 'characters.json'),
      new File([new Uint8Array(copyBytes.length)], 'voice (1).ogg'),
      voice,
      ...Array.from({ length: 64 }, (_, i) => new File([], String(i))),
    ];
    const run = () =>
      importBaChapter(
        recipe.episode,
        files,
        new AbortController().signal,
        () => {},
      );
    await run();
    const sent = extract.mock.calls[0][0].files as File[];
    expect(sent[0]).toBe(first);
    expect(sent[2].name).toBe('voice.ogg');
    expect(await sent[2].bytes()).toEqual(new Uint8Array(copyBytes.length));
    [files[0], files[1]] = [second, first];
    files[3] = new File([copyBytes], 'other.ogg');
    await run();
    const reordered = extract.mock.calls[1][0].files as File[];
    expect(reordered[0]).toBe(second);
    expect(reordered[2]).toBe(voice);
    files[4] = new File([], 'voice.ogg');
    await expect(run()).rejects.toThrow('missing or have the wrong size');
    files.splice(4, 1);
    await expect(run()).rejects.toThrow('missing or have the wrong size');
    expect(extract).toHaveBeenCalledTimes(2);

    // The selection can change while the asynchronous preflight is pending.
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          files.push(voice);
        },
      },
    });
    await run();
    expect((extract.mock.calls[2][0].files as File[])[2]).toBe(voice);
  });
});

describe('direct BA media cache writes, rollback, and desktop skip-rehash', () => {
  it('writes directly to onlystory.media.v1 without staging cache and skips reused outputs', async () => {
    const { stores, createdNames, putCounts, mock } = createCachesMock();
    vi.stubGlobal('caches', mock);
    const { recipe, storyBytes, charBytes, copyBytes, copyUrl } =
      makeMinimalBaRecipe(9001);

    const files = [
      new File([storyBytes], 'source.json'),
      new File([charBytes], 'characters.json'),
      new File([copyBytes], 'voice.ogg'),
    ];

    const first = await runBaWorker({ recipe, files });
    expect(first.outputs).toBe(1);
    // No staging cache ever created!
    expect(
      createdNames.some((name) => name.startsWith('onlystory.ba-staging')),
    ).toBe(false);
    // Output written directly once with Content-Length header.
    expect(putCounts.get(copyUrl)).toBe(1);
    const cached = await (await mock.open('onlystory.media.v1')).match(copyUrl);
    expect(cached?.headers.get('Content-Length')).toBe(
      String(copyBytes.byteLength),
    );
    expect(stores.get('onlystory.ba-output.v1')?.size).toBe(1);

    // Second run with reused output does NOT re-write the reused media file!
    const second = await runBaWorker({
      recipe,
      files: [
        new File([storyBytes], 'source.json'),
        new File([charBytes], 'characters.json'),
      ],
    });
    expect(second.outputs).toBe(1);
    expect(putCounts.get(copyUrl)).toBe(1);
  });

  it('rolls back newly written keys on mid-run error without deleting pre-existing reused outputs', async () => {
    const { stores, mock } = createCachesMock();
    vi.stubGlobal('caches', mock);
    const { recipe, storyBytes, charBytes, copyBytes, copyUrl } =
      makeMinimalBaRecipe(9002);
    // Add a second output whose checksum will fail!
    const badBytes = new TextEncoder().encode('tampered');
    recipe.inputs.push({
      id: 4,
      filename: 'bad.ogg',
      url: 'https://example.test/bad.ogg',
      bytes: badBytes.byteLength,
      sha256: sha256Hex(badBytes),
    });
    recipe.outputs.push({
      kind: 'copy',
      input: 4,
      url: '/private/ba-jp/9002/media/bad.ogg',
      sha256: '0'.repeat(64), // intentionally mismatched output checksum
    });

    await expect(
      runBaWorker({
        recipe,
        files: [
          new File([storyBytes], 'source.json'),
          new File([charBytes], 'characters.json'),
          new File([copyBytes], 'voice.ogg'),
          new File([badBytes], 'bad.ogg'),
        ],
      }),
    ).rejects.toThrow('Output checksum mismatch');

    // First output written before the failure must be rolled back!
    expect(stores.get('onlystory.media.v1')?.has(copyUrl)).toBe(false);
    expect(
      stores
        .get('onlystory.media.v1')
        ?.has('/private/ba-jp/9002/media/bad.ogg'),
    ).toBe(false);
    expect(
      stores.get('onlystory.media.v1')?.has(recipe.episode.content!.url),
    ).toBe(false);
  });

  it('skips redundant input SHA-256 for Desktop-verified inputs while still verifying untrusted File inputs', async () => {
    const { mock } = createCachesMock();
    vi.stubGlobal('caches', mock);
    const { recipe, storyBytes, charBytes, copyBytes } =
      makeMinimalBaRecipe(9003);

    // Verified Desktop loopback URL + verified transferred Uint8Array:
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/1')) return new Response(storyBytes);
        if (url.endsWith('/2')) return new Response(charBytes);
        throw Error('Unexpected URL ' + url);
      }),
    );

    const digestSpy = vi.spyOn(crypto.subtle, 'digest');
    await runBaWorker({
      recipe,
      files: [
        {
          id: 1,
          filename: 'source.json',
          bytes: storyBytes.byteLength,
          sha256: recipe.inputs[0].sha256,
          url: 'http://127.0.0.1:9999/__onlystory/originals/token/1',
          verified: true,
        },
        {
          id: 2,
          filename: 'characters.json',
          bytes: charBytes.byteLength,
          sha256: recipe.inputs[1].sha256,
          url: 'http://127.0.0.1:9999/__onlystory/originals/token/2',
          verified: true,
        },
        {
          id: 3,
          filename: 'voice.ogg',
          bytes: copyBytes.byteLength,
          sha256: recipe.inputs[2].sha256,
          buffer: copyBytes,
          verified: true,
        },
      ],
    });
    // Verified Desktop inputs skipped input-stage SHA-256 hashing completely:
    // only receipt lookup, output verification, and receipt write hashed (3 calls total vs 6 for untrusted Files).
    const verifiedDigestCount = digestSpy.mock.calls.length;
    expect(verifiedDigestCount).toBe(3);

    digestSpy.mockClear();
    const untrusted = makeMinimalBaRecipe(9005);
    await runBaWorker({
      recipe: untrusted.recipe,
      files: [
        new File([untrusted.storyBytes], 'source.json'),
        new File([untrusted.charBytes], 'characters.json'),
        new File([untrusted.copyBytes], 'voice.ogg'),
      ],
    });
    expect(digestSpy.mock.calls.length).toBe(verifiedDigestCount + 3);

    // Untrusted File with same length but corrupted byte MUST fail SHA-256 verification!
    const corrupt = copyBytes.slice();
    corrupt[0] ^= 0xff;
    await expect(
      runBaWorker({
        recipe: makeMinimalBaRecipe(9004).recipe,
        files: [
          new File([makeMinimalBaRecipe(9004).storyBytes], 'source.json'),
          new File([makeMinimalBaRecipe(9004).charBytes], 'characters.json'),
          new File([corrupt], 'voice.ogg'),
        ],
      }),
    ).rejects.toThrow('Original checksum mismatch');
  });

  it('bounds prepared chapters until extraction releases their originals', async () => {
    vi.stubGlobal('caches', createCachesMock().mock);
    vi.stubGlobal('navigator', {});
    const { recipe, storyBytes, charBytes, copyBytes } =
      makeMinimalBaRecipe(9006);
    const files = [
      new File([storyBytes], 'source.json'),
      new File([charBytes], 'characters.json'),
      new File([copyBytes], 'voice.ogg'),
    ];
    const load = vi.spyOn(baCatalog, 'loadBaRecipe').mockResolvedValue(recipe);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const extract = vi
      .spyOn(getBaWorkerPool(), 'runChapter')
      .mockImplementation(async () => {
        await gate;
        if (extract.mock.calls.length === 1) throw Error('Extraction failed');
        return { installationFiles: ['/installed'] };
      });
    const report = vi.fn();
    const batch = Array.from({ length: BA_PIPELINE_CHAPTERS + 2 }, () =>
      importBaChapter(
        recipe.episode,
        files,
        new AbortController().signal,
        report,
      ),
    );
    await vi.waitFor(() => expect(extract).toHaveBeenCalledOnce());
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Waiting for another story to finish importing',
        fraction: 0.6,
      }),
    );
    const prepared = load.mock.calls.length;
    release();
    const results = await Promise.allSettled(batch);
    expect(prepared).toBe(BA_PIPELINE_CHAPTERS);
    expect(extract).toHaveBeenCalledTimes(batch.length);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
      batch.length - 1,
    );
  });

  it('does not cancel unrelated desktop transfers when one original fails', async () => {
    vi.stubGlobal('caches', createCachesMock().mock);
    vi.stubGlobal('navigator', {});
    const { recipe } = makeMinimalBaRecipe(9007);
    vi.spyOn(baCatalog, 'loadBaRecipe').mockResolvedValue(recipe);
    const cancelDownloads = vi.fn(async () => {});
    vi.stubGlobal('window', {
      onlystoryDesktop: {
        prepareOriginal: vi
          .fn()
          .mockRejectedValue(Error('Original unavailable')),
        cancelDownloads,
      },
    });

    await expect(
      importBaChapter(
        recipe.episode,
        undefined,
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('Original unavailable');
    expect(cancelDownloads).not.toHaveBeenCalled();
  });

  it('passes the blocked Android prologue host through to the download UI', async () => {
    vi.stubGlobal('caches', createCachesMock().mock);
    const { episode, inputs } = await import('./ba/recipe.json');
    const host = new URL(inputs[0].url).hostname;
    const error = Error(`Network error (${host}): Connection timed out`);
    const prepareOriginal = vi.fn().mockRejectedValue(error);
    vi.stubGlobal('window', {
      onlystoryDesktop: { platform: 'android', prepareOriginal },
    });
    await expect(
      importBaChapter(
        episode as Episode,
        undefined,
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toBe(error);
    expect(prepareOriginal).toHaveBeenCalledWith(inputs[0].id);
  });

  it('exposes tuned BA concurrency constants and deduplicates in-flight Desktop downloads', async () => {
    expect(BA_DOWNLOAD_CONCURRENCY).toBeGreaterThanOrEqual(6);
    expect(BA_PIPELINE_CHAPTERS).toBeGreaterThanOrEqual(2);

    const { mock } = createCachesMock();
    vi.stubGlobal('caches', mock);
    const prepareCalls = new Map<number, number>();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    vi.stubGlobal('window', {
      onlystoryDesktop: {
        platform: 'win32',
        readOriginal: vi.fn(),
        prepareOriginal: vi.fn(async (id: number) => {
          prepareCalls.set(id, (prepareCalls.get(id) ?? 0) + 1);
          await gate;
          return {
            kind: 'bytes' as const,
            bytes: new Uint8Array(1),
            sha256: 'a'.repeat(64),
            verified: true as const,
          };
        }),
        cancelDownloads: vi.fn(async () => {}),
      },
    });
    vi.stubGlobal('navigator', {});

    const prologueEpisode = (await import('./ba/recipe.json'))
      .episode as Episode;
    const abortA = new AbortController();
    const abortB = new AbortController();
    const jobA = importBaChapter(
      prologueEpisode,
      undefined,
      abortA.signal,
      () => {},
    );
    const jobB = importBaChapter(
      prologueEpisode,
      undefined,
      abortB.signal,
      () => {},
    );
    const rejA = expect(jobA).rejects.toThrow();
    const rejB = expect(jobB).rejects.toThrow();

    await vi.waitFor(() =>
      expect(prepareCalls.size).toBeGreaterThanOrEqual(
        Math.min(BA_DOWNLOAD_CONCURRENCY, 2),
      ),
    );
    // Both chapters share the exact same in-flight Desktop prepareOriginal calls!
    for (const count of prepareCalls.values()) expect(count).toBe(1);

    abortA.abort();
    abortB.abort();
    releaseFirst();
    await rejA;
    await rejB;
  });
});

describe('shared BA input transfers', () => {
  const input = {
    id: 0,
    filename: 'bg.jpg',
    url: 'https://example.test/bg.jpg',
    path: 'bg.jpg',
    crc: '1',
    bytes: 1,
    role: 'background' as const,
  };
  const result = () => ({
    kind: 'bytes' as const,
    bytes: Uint8Array.of(1),
    verified: true as const,
    sha256: 'digest',
  });
  it('shares verified inputs across live chapters without conflating chapter-local IDs or CRCs', async () => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepare = vi.fn(async () => {
      await ready;
      return result();
    });
    const first = new AbortController();
    const second = new AbortController();
    const canceled = downloadBaInputs([input], prepare, first.signal, () => {});
    const remaining = downloadBaInputs(
      [
        { ...input, id: 4 },
        { ...input, crc: '2' },
      ],
      prepare,
      second.signal,
      () => {},
    );
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    first.abort();
    await expect(canceled).rejects.toMatchObject({ name: 'AbortError' });
    release();
    const { files } = await remaining;
    expect(files).toHaveLength(2);
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 4 }),
        expect.objectContaining({ id: 0 }),
      ]),
    );
    expect(prepare).toHaveBeenCalledTimes(2);
  });
  it('enforces one limit across pinned and live requests and releases queued slots on cancel', async () => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepare = vi.fn(async () => {
      await ready;
      return result();
    });
    vi.stubGlobal('window', { onlystoryDesktop: { prepareOriginal: prepare } });
    const cancel = new AbortController();
    const jobs = Array.from({ length: BA_DOWNLOAD_CONCURRENCY }, (_, id) => ({
      ...input,
      id,
      url: input.url + id,
    }));
    const live = downloadBaInputs(
      jobs,
      prepare,
      new AbortController().signal,
      () => {},
    );
    const pinned = downloadBaInputs(
      [
        {
          id: 1,
          filename: 'pinned',
          url: 'https://example.test/pinned',
          bytes: 1,
          sha256: 'digest',
        },
      ],
      undefined,
      cancel.signal,
      () => {},
    );
    await vi.waitFor(() =>
      expect(prepare).toHaveBeenCalledTimes(BA_DOWNLOAD_CONCURRENCY),
    );
    cancel.abort();
    await expect(pinned).rejects.toMatchObject({ name: 'AbortError' });
    release();
    expect((await live).files).toHaveLength(BA_DOWNLOAD_CONCURRENCY);
    expect(prepare).toHaveBeenCalledTimes(BA_DOWNLOAD_CONCURRENCY);
  });
});

it('unavailable community textures do not block unrelated stories or excuse missing original files', async () => {
  const { mock } = createCachesMock();
  vi.stubGlobal('caches', mock);
  const { recipe, storyBytes, charBytes, copyBytes } =
    makeMinimalBaRecipe(9910);
  const input = {
    id: 4,
    filename: 'fire2.png',
    url: 'https://yuuka.cdn.diyigemt.com/image/ba-all-data/effectTexture/fire2.png',
    bytes: 1627,
    sha256: 'b'.repeat(64),
  };
  const url =
    '/private/ba-jp/shared/media/effects/underfire-reference/fire2.png';
  vi.stubGlobal('window', {
    onlystoryDesktop: {
      prepareOriginal: vi.fn().mockRejectedValue(Error('Host unavailable')),
    },
  });
  const request = (url: string) =>
    downloadBaInputs(
      [{ ...input, url }],
      undefined,
      new AbortController().signal,
      () => {},
    );
  const { unavailableInputs } = await request(input.url);
  expect(unavailableInputs).toEqual(new Set([4]));
  await expect(request('https://example.org/fire2.png')).rejects.toThrow(
    'Host unavailable',
  );
  const chapter = {
    ...recipe,
    inputs: [...recipe.inputs, input],
    outputs: [...recipe.outputs, { kind: 'copy', input: 4, url }],
    assets: { ...recipe.assets, effects: { BA_UnderFire_Fire2: url } },
  };
  const files = [
    new File([storyBytes], 'source.json'),
    new File([charBytes], 'characters.json'),
    new File([copyBytes], 'voice.ogg'),
  ];
  const result = await runBaWorker({
    recipe: chapter,
    files,
    unavailableInputs,
  });
  expect(result.installationFiles).not.toContain(url);
  expect(result.diagnostics).toBeUndefined();
  const scene = await (await (
    await mock.open('onlystory.media.v1')
  ).match(recipe.episode.content!.sceneUrl!))!.json();
  expect(scene.omittedReferenceArt).toEqual([url]);
  expect(scene.assets.effects).toEqual({});

  // A local folder can lack exactly the same community files as a desktop
  // download. The worker must still verify every game original.
  vi.stubGlobal('navigator', {});
  vi.spyOn(baCatalog, 'loadBaRecipe').mockResolvedValue(chapter);
  const extract = vi
    .spyOn(getBaWorkerPool(), 'runChapter')
    .mockResolvedValue(result);
  const local = (selection: File[]) =>
    importBaChapter(
      recipe.episode,
      selection,
      new AbortController().signal,
      () => {},
    );
  await local(files);
  expect(extract.mock.calls[0][0].unavailableInputs).toEqual(unavailableInputs);
  await expect(local(files.slice(1))).rejects.toThrow(
    'missing or have the wrong size',
  );
  expect(extract).toHaveBeenCalledOnce();

  // A sibling chapter can finish extracting the shared texture while this
  // one waits for its turn. Prefer that verified output over an omission.
  await runBaWorker({
    recipe: chapter,
    files,
    unavailableInputs,
    preverifiedReused: [{ url, bytes: input.bytes, sha256: input.sha256 }],
  });
  const refreshed = await (await (
    await mock.open('onlystory.media.v1')
  ).match(recipe.episode.content!.sceneUrl!))!.json();
  expect(refreshed.omittedReferenceArt).toBeUndefined();
  expect(refreshed.assets.effects.BA_UnderFire_Fire2).toBe(url);
});
