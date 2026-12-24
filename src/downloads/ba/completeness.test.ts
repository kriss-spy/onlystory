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
