import { expect, it, vi, afterEach } from 'vitest';
import type { Episode } from '../../model';
import { verifyBaInstallation, assertBaAssets } from './completeness';
import { BaWorkerPool, type WorkerLike } from './worker-pool';
import type { BaAssets } from '../../playback/ba/types';

const id = 'ba-jp-990097';
const prefix = '/private/ba-live/990097/';
const content = {
  url: prefix + 'chapter.json',
  sceneUrl: prefix + 'scene.json',
};
const episode = {
  id,
  content,
  assets: Object.values(content),
  dynamicSource: { kind: 'ba-live' },
} as Episode;
const url = prefix + 'media/bg_1.jpg';
const file = { url, bytes: 2, sha256: 'a'.repeat(64) };
const assets = {
  files: [file],
  backgrounds: { 1: { url, name: 'test' } },
} as unknown as BaAssets;
const scene = { version: 1, id, steps: [{ id: 'start' }], assets };
const chapter = { version: 1, id, nodes: [{ id: 'start' }] };
const inventory = [...episode.assets, url];

function fixture() {
  const data = new Map([
    [content.url, Response.json(chapter)],
    [content.sceneUrl, Response.json(scene)],
    [url, new Response('ok')],
  ]);
  const cache = {
    match: async (key: string) => data.get(key)?.clone(),
    put: async (key: string, r: Response) => data.set(key, r),
    delete: async (key: string) => data.delete(key),
  } as unknown as Cache;
  return { cache, data };
}
afterEach(() => vi.unstubAllGlobals());

it('checks scene references, inventory membership, and actual cache entries', async () => {
  const { cache, data } = fixture();
  await verifyBaInstallation(cache, episode, inventory);
  expect(() =>
    assertBaAssets({
      ...assets,
      music: {
        242: { url: prefix + 'bgm_242.ogg', gain: 1, loopStart: 0, loopEnd: 0 },
      },
    }),
  ).toThrow('bgm_242.ogg');
  await expect(
    verifyBaInstallation(cache, episode, episode.assets),
  ).rejects.toThrow(url);
  data.set(url, new Response('x'));
  await expect(verifyBaInstallation(cache, episode, inventory)).rejects.toThrow(
    url,
  );
  data.set(url, new Response('ok'));
  data.set(
    content.sceneUrl,
    Response.json({ ...scene, steps: [{ id: 'other' }] }),
  );
  await expect(verifyBaInstallation(cache, episode, inventory)).rejects.toThrow(
    'do not match',
  );
});

it('identifies omitted outputs on legacy downloads without forcing local partial imports online', async () => {
  const { cache, data } = fixture();
  const partial = {
    ...scene,
    diagnostics: [{ code: 'missing-media-output', detail: 'lost background' }],
  };
  data.set(content.sceneUrl, Response.json(partial));
  await expect(verifyBaInstallation(cache, episode, inventory)).rejects.toThrow(
    'lost background',
  );
  data.set(content.sceneUrl, Response.json({ ...partial, localImport: true }));
  await verifyBaInstallation(cache, episode, inventory);
});

it.each(['error', 'cancel'])(
  'restores a previous chapter before releasing a failed repair (%s)',
  async (failure) => {
    const { cache, data } = fixture();
    vi.stubGlobal('caches', { open: async () => cache });
    const controller = new AbortController();
    const pool = new BaWorkerPool({
      maxWorkers: 1,
      createWorker() {
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate: () => {},
          postMessage() {
            for (const key of [url, content.sceneUrl]) {
              worker.onmessage?.({ data: { type: 'written', url: key } });
              data.set(key, new Response('partial'));
            }
            if (failure === 'cancel') controller.abort();
            else
              worker.onmessage?.({
                data: { type: 'error', message: 'failed' },
              });
          },
        };
        return worker;
      },
    });
    try {
      await expect(
        pool.runChapter(
          { recipe: { episode, outputs: [{ url }] } },
          [],
          { onProgress: () => {}, onConvert: async () => new Uint8Array() },
          controller.signal,
        ),
      ).rejects.toThrow();
      await verifyBaInstallation(cache, episode, inventory);
    } finally {
      pool.dispose();
    }
  },
);

it('reuses only successful, sized media reads within one startup scan', async () => {
  const { cache, data } = fixture();
  const extra = prefix + 'source.json';
  data.set(extra, Response.json({}));
  const match = vi.spyOn(cache, 'match');
  const sizes = new Map<string, number>();
  const check = () =>
    verifyBaInstallation(
      cache,
      episode,
      [...inventory, extra],
      undefined,
      sizes,
    );
  expect(await check()).toBe(file.bytes);
  expect(await check()).toBe(file.bytes);
  expect(sizes).toEqual(new Map([[url, file.bytes]]));
  expect(match.mock.calls.map(([key]) => key)).toEqual([
    ...inventory,
    extra,
    ...episode.assets,
    extra,
  ]);

  data.set(url, new Response('truncated'));
  await expect(verifyBaInstallation(cache, episode, inventory)).rejects.toThrow(
    url,
  );
  await expect(
    verifyBaInstallation(cache, episode, inventory, undefined, new Map()),
  ).rejects.toThrow(url);
  data.set(
    content.sceneUrl,
    Response.json({
      ...scene,
      assets: { ...assets, files: [{ ...file, bytes: 3 }] },
    }),
  );
  await expect(check()).rejects.toThrow(url);
  expect(sizes.has(url)).toBe(false);
  data.set(url, new Response('new'));
  expect(await check()).toBe(3);
  expect(sizes.get(url)).toBe(3);
});

it('does not remember invalid responses or skip unsized inventory checks', async () => {
  const { cache, data } = fixture();
  const sizes = new Map<string, number>();
  const check = () =>
    verifyBaInstallation(cache, episode, inventory, undefined, sizes);
  for (const bad of [
    new Response('ok', { status: 404 }),
    new Response('ok', { headers: { 'Content-Type': 'text/html' } }),
    new Response('ok', { headers: { 'Content-Length': '3' } }),
  ]) {
    data.set(url, bad);
    await expect(check()).rejects.toThrow(url);
    expect(sizes.size).toBe(0);
  }
  data.set(url, new Response('ok'));
  await check();
  data.set(
    content.sceneUrl,
    Response.json({ ...scene, assets: { files: [] } }),
  );
  data.set(url, new Response('ok', { status: 500 }));
  await expect(check()).rejects.toThrow(url);
});

it('bounds startup matches and reads headerless bodies one at a time', async () => {
  const { cache, data } = fixture();
  const files = Array.from({ length: 20 }, (_, i) => ({
    ...file,
    url: url + i,
  }));
  data.set(content.sceneUrl, Response.json({ ...scene, assets: { files } }));
  let matches = 0,
    peak = 0,
    reading = 0,
    bodies = 0;
  cache.match = async (key) => {
    const response = data.get(String(key));
    if (response) return response.clone();
    peak = Math.max(peak, ++matches);
    await Promise.resolve();
    matches--;
    const media = new Response('ok');
    const read = media.arrayBuffer.bind(media);
    media.arrayBuffer = async () => {
      expect(++reading).toBe(1);
      const bytes = await read();
      reading--;
      bodies++;
      return bytes;
    };
    return media;
  };
  const filesToCheck = [...episode.assets, ...files.map((f) => f.url)];
  expect(
    await verifyBaInstallation(
      cache,
      episode,
      filesToCheck,
      undefined,
      new Map(),
    ),
  ).toBe(40);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(8);
  expect(bodies).toBe(files.length);
});

it.each(['failure', 'abort'])(
  'drains outstanding startup reads on %s and stops scheduling',
  async (mode) => {
    const { cache, data } = fixture();
    const controller = new AbortController();
    const error = Error('interrupted');
    let started = 0,
      finished = 0;
    cache.match = async (key) => {
      if (episode.assets.includes(String(key)))
        return data.get(String(key))!.clone();
      started++;
      if (key === url) {
        if (mode === 'failure') throw error;
        controller.abort(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished++;
      return new Response('ok');
    };
    const files = [
      ...inventory,
      ...Array.from({ length: 20 }, (_, i) => url + i),
    ];
    await expect(
      verifyBaInstallation(cache, episode, files, controller.signal, new Map()),
    ).rejects.toBe(error);
    expect(started).toBeLessThanOrEqual(8);
    expect(finished).toBe(started - (mode === 'failure' ? 1 : 0));
  },
);
