import { expect, it, vi } from 'vitest';
import { episodes } from '../fixtures';
import {
  clearGfl1SessionCaches,
  downloadDynamicGfl1Chapter,
} from './gfl1-live';
import type { DesktopCatalogAssetSpec } from './providers';

vi.mock('unity-asset-reader', () => ({
  load: () => ({
    assets: () => [],
    objects: [
      {
        type: 49,
        read: () => ({
          m_Name: 'AudioTemplate',
          m_Script: new TextEncoder().encode('AudioBGM|Theme|Theme_loop|BGM\n'),
        }),
      },
    ],
  }),
}));

function createMemoryCache(): Cache {
  const files = new Map<string, Response>();
  return {
    match: async (url: string) => files.get(url)?.clone(),
    put: async (url: string, body: Response) => {
      files.set(url, body);
    },
  } as unknown as Cache;
}

it('passes the compressed GFL1 checksums and resolves a binary template to a per-track bank across restarts', async () => {
  const story = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1-install-test',
  };
  const cache = createMemoryCache();
  const hash = (digit: string) => Array(20).fill(digit.repeat(2)).join('-');
  const manifest = {
    BaseAssetBundles: [
      {
        assetBundleName: 'asset_textes',
        resname: 'template',
        fileHashs: [hash('A')],
        sizeCompress: 1,
      },
    ],
    bytesData: [
      {
        fileName: 'Theme_loop.acb',
        resname: 'music',
        fileHash: hash('C'),
        fileHashs: [hash('B')],
        sizeCompress: 2,
      },
    ],
  };
  const specs: DesktopCatalogAssetSpec[] = [];
  const desktopFetch = vi.fn(async (url: string) => {
    const text = url.endsWith('resdata_no_hash.json')
      ? JSON.stringify(manifest)
      : url.endsWith('profiles.txt')
        ? 'black'
        : '()||<BGM>Theme</BGM>:Hello!\n';
    return {
      bytes: new TextEncoder().encode(text),
      status: 200,
      contentType: 'text/plain',
    };
  });
  for (let i = 0; i < 2; i++) {
    clearGfl1SessionCaches();
    await downloadDynamicGfl1Chapter(
      story,
      cache,
      new AbortController().signal,
      undefined,
      {
        desktopFetch,
        convertAudio: async () => new Uint8Array(),
        readCatalogAsset: async (spec) => {
          specs.push(spec);
          return new Uint8Array(spec.bytes);
        },
      },
    );
  }
  const expected = [
    { filename: 'template.ab', sha1: 'a'.repeat(40), bytes: 1 },
    { filename: 'music.dat', sha1: 'b'.repeat(40), bytes: 2 },
  ];
  expect(specs).toMatchObject([...expected, ...expected]);
  expect(
    desktopFetch.mock.calls.filter(([url]) =>
      url.endsWith('resdata_no_hash.json'),
    ),
  ).toHaveLength(1);
});

it('caches only the resolved GFL1 bundles and reuses them after a restart', async () => {
  const story = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1-index',
  };
  const cache = createMemoryCache();
  const bg = {
    assetBundleName: 'Resource_AvgTexture_1',
    resname: 'bg',
    sizeCompress: 10,
    fileHashs: ['bg-hash'],
  };
  const prefab = {
    assetBundleName: 'AvgPicPrefabs_2',
    resname: 'portrait',
    sizeCompress: 20,
  };
  const manifest = {
    resVison: '42',
    resUrl: 'http://cdn.test',
    BaseAssetBundles: [
      {
        ...bg,
        assetAllRes: [{ resName: 'Hall.png' }, { resName: 'Yard.jpg' }],
      },
      // Irrelevant bundles can have unusable asset lists.
      { assetBundleName: 'other', resname: 'unused', assetAllRes: [null] },
    ],
    AddAssetBundles: [
      { ...bg, resname: 'new', assetAllRes: [{ resName: 'HALL.jpg' }] },
      { ...prefab, assetAllRes: [{ resName: 'M4A1.prefab' }] },
    ],
  };
  const requested: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('resdata_no_hash.json')) {
      requested.push('manifest');
      return Response.json(manifest);
    }
    if (url.endsWith('profiles.txt')) return new Response('Hall');
    if (url.endsWith('.txt'))
      return new Response('M4A1(0)||<BIN>0</BIN>:Hi!\n');
    requested.push(url);
    return new Response(new Uint8Array(10));
  };
  for (let i = 0; i < 2; i++) {
    clearGfl1SessionCaches();
    await downloadDynamicGfl1Chapter(
      story,
      cache,
      new AbortController().signal,
      undefined,
      { fetchImpl },
    );
  }
  const urls = ['https://cdn.test/new.ab', 'https://cdn.test/portrait.ab'];
  expect(requested).toEqual(['manifest', ...urls, ...urls]);
  const saved = await cache.match(
    '/private/gfl1/meta/resdata-index-us.v3.json',
  );
  expect(await saved?.text()).toBe(
    JSON.stringify({
      v: 1,
      version: '42',
      cdnBase: 'https://cdn.test/',
      bg: [
        ['hall', { ...bg, resname: 'new' }],
        ['yard', bg],
      ],
      prefab: [['m4a1', prefab]],
      acb: [],
    }),
  );
});

function browserDownload() {
  clearGfl1SessionCaches();
  const story = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1--76-A-4',
  };
  const bundles = Array.from({ length: 6 }, (_, i) => ({
    assetBundleName: 'resource_avgtexture_' + i,
    assetAllRes: [{ resName: 'scene' + i + '.png' }],
    resname: 'bundle' + i,
    sizeCompress: 100,
  }));
  const cache = {
    match: async () => undefined,
    put: vi.fn(),
  } as unknown as Cache;
  let requests = 0;
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('resdata_no_hash.json'))
      return Response.json({ BaseAssetBundles: bundles });
    if (url.endsWith('profiles.txt'))
      return new Response(bundles.map((_, i) => 'scene' + i).join('\n'));
    if (url.endsWith('.txt'))
      return new Response(
        bundles.map((_, i) => '()||<BIN>' + i + '</BIN>:Line\n').join(''),
      );
    if (url.endsWith('/bundle0.ab') && ++requests === 1)
      return new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
          cancel,
        }),
      );
    return new Response(new Uint8Array(100));
  };
  const run = (signal = new AbortController().signal) => {
    const updates: { fraction: number; bytes: number; done: number }[] = [];
    const finished = downloadDynamicGfl1Chapter(
      story,
      cache,
      signal,
      ({ fraction, bytes, filesDone }) => {
        updates.push({ fraction, bytes, done: filesDone });
      },
      { fetchImpl },
    );
    return { updates, finished };
  };
  return {
    run,
    cancel,
    get stream() {
      return stream;
    },
    get requests() {
      return requests;
    },
  };
}

it('reports partial bytes before the first of six GFL1 bundles closes, even for shared downloads', async () => {
  const source = browserDownload();
  const first = new AbortController();
  const a = source.run(first.signal);
  const b = source.run();
  await vi.waitFor(() => expect(source.stream).toBeDefined());
  const previous = b.updates.at(-1)!;
  expect(previous.done).toBe(2);
  source.stream.enqueue(new Uint8Array(50));
  await vi.waitFor(() =>
    expect(b.updates.at(-1)!.bytes).toBe(previous.bytes + 50),
  );
  expect(b.updates.at(-1)!.done).toBe(2);
  expect(b.updates.at(-1)!.fraction).toBeGreaterThan(previous.fraction);
  first.abort();
  await expect(a.finished).rejects.toMatchObject({ name: 'AbortError' });
  expect(source.cancel).not.toHaveBeenCalled();
  source.stream.enqueue(new Uint8Array(50));
  source.stream.close();
  await b.finished;
  expect(source.requests).toBe(1);
  const fractions = b.updates.map((p) => p.fraction);
  expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
});

it('times out only after an idle GFL1 transfer and permits a fresh retry', async () => {
  vi.useFakeTimers();
  try {
    const source = browserDownload();
    const job = source.run();
    const failed = expect(job.finished).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(20000);
    source.stream.enqueue(new Uint8Array(50));
    await vi.advanceTimersByTimeAsync(20000);
    expect(source.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11000);
    expect(source.cancel).toHaveBeenCalledOnce();
    await failed;
    await source.run().finished;
    expect(source.requests).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it('stops the request when the last GFL1 story cancels and can immediately start again', async () => {
  const source = browserDownload();
  const controller = new AbortController();
  const job = source.run(controller.signal);
  await vi.waitFor(() => expect(source.stream).toBeDefined());
  controller.abort();
  await expect(job.finished).rejects.toMatchObject({ name: 'AbortError' });
  await source.run().finished;
  expect(source.cancel).toHaveBeenCalledOnce();
  expect(source.requests).toBe(2);
});
