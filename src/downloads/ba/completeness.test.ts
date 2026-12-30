import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { planBaChapterAssets } from '../ba-live';
import { expect, it, vi, afterEach } from 'vitest';
import type { Episode } from '../../model';
import {
  verifyBaInstallation,
  verifyBaReader,
  assertBaAssets,
} from './completeness';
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
  music: {},
  sounds: {},
  voices: {},
  effects: {},
  emotions: {},
  characters: {},
  transitions: {},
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

function readerFixture() {
  const { cache, data } = fixture();
  const text = { ja: 'test', en: 'test', 'zh-CN': 'test' };
  const entryNodeId = '990097:0';
  const passage = {
    id: entryNodeId,
    speaker: '',
    kind: 'text',
    text,
    scene: { background: 'platform', actors: [] },
    source: { script: '990097', contentId: 990097, row: 0, index: 0 },
    next: '990097:end',
  };
  const story = {
    ...chapter,
    entryNodeId,
    format: 'ba-text-v1',
    nodes: [
      passage,
      {
        id: passage.next,
        kind: 'end',
        text,
        speaker: '',
        scene: passage.scene,
      },
    ],
  };
  const row = { row: 0, TextJp: 'test', ScriptKr: '#na;test', BGName: 1 };
  const program = {
    ...scene,
    steps: [
      { id: entryNodeId, rows: [row] },
      { id: passage.next, rows: [] },
    ],
    assets: {
      ...assets,
      files: [
        {
          ...file,
          sha256:
            '2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df',
        },
      ],
    },
  };
  const live = { ...episode, acquisition: 'ba-live-v1' } as Episode;
  data.set(content.url, Response.json(story));
  data.set(content.sceneUrl, Response.json(program));
  return { cache, data, live, story, program, row };
}

it('hashes each installed file before reading, including files with unchanged sizes', async () => {
  const { cache, data, live } = readerFixture();
  vi.stubGlobal('fetch', vi.fn());
  expect(await verifyBaReader(cache, live, inventory)).toBe(2);
  data.set(url, new Response('no'));
  await verifyBaInstallation(cache, live, inventory);
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'damaged file',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects broken graph targets and missing or misaligned cues on later steps', async () => {
  const { cache, data, live, story, program, row } = readerFixture();
  data.set(
    content.url,
    Response.json({
      ...story,
      nodes: [{ ...story.nodes[0], next: 'missing' }, story.nodes[1]],
    }),
  );
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'passage target',
  );
  data.set(content.url, Response.json(story));
  program.steps[1].rows.push({ ...row, row: 1, BGName: 12 });
  data.set(content.sceneUrl, Response.json(program));
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'BGName 12',
  );
  program.steps[0].rows.length = 0;
  data.set(content.sceneUrl, Response.json(program));
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'scene rows',
  );
});

it('surfaces declared limitations before playback of local partial chapters', async () => {
  const { cache, data, live, program } = readerFixture();
  const warn = vi.fn();
  data.set(
    content.sceneUrl,
    Response.json({
      ...program,
      localImport: true,
      diagnostics: [{ code: 'missing-bgname', detail: 'No background' }],
    }),
  );
  await verifyBaReader(cache, live, inventory, undefined, warn);
  expect(warn).toHaveBeenCalledWith(['No background']);
});

function previewFixture(count = 1) {
  const { live, story, program } = readerFixture();
  const files = program.assets.files;
  for (let i = 1; i < count; i++) files.push({ ...files[0], url: url + i });
  const loaded = {
    ...live,
    nodes: story.nodes,
    entryNodeId: story.entryNodeId,
    renderer: { id: 'ba-scene', payload: program },
  } as Episode;
  return { loaded, files };
}

it('checks preview media on the same origin and refuses unsafe file paths', async () => {
  const { loaded, files } = previewFixture();
  const request = vi.fn(async () => new Response('ok'));
  vi.stubGlobal('fetch', request);
  await verifyBaReader(null, loaded, loaded.assets);
  expect(request).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ mode: 'same-origin', redirect: 'error' }),
  );
  files.push({ ...file, url: prefix + 'media/../bad.png' });
  await expect(verifyBaReader(null, loaded, loaded.assets)).rejects.toThrow(
    'invalid media location',
  );
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  null,
  { ...file, url: 123 },
  { ...file, url: prefix + 'media/.\t./bad.png' },
  { ...file, bytes: -1 },
  { ...file, sha256: [file.sha256] },
])(
  'rejects malformed inventory before fetching any preview media (%j)',
  async (invalid) => {
    const { loaded, files } = previewFixture(6);
    files[5] = invalid as unknown as typeof file;
    vi.stubGlobal('fetch', vi.fn());
    await expect(verifyBaReader(null, loaded, [])).rejects.toThrow(
      /invalid media/,
    );
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('does not fetch an already canceled preview', async () => {
  const { loaded } = previewFixture(6);
  vi.stubGlobal('fetch', vi.fn());
  const error = Error('left preview');
  await expect(
    verifyBaReader(null, loaded, [], AbortSignal.abort(error)),
  ).rejects.toBe(error);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([2, 1024 * 1024])(
  'stops immediately when fetch aborts synchronously (%i bytes)',
  async (size) => {
    const { loaded, files } = previewFixture(6);
    files[0].bytes = size;
    const caller = new AbortController();
    const error = Error('left preview');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        caller.abort(error);
        throw Error('fetch interrupted');
      }),
    );
    await expect(verifyBaReader(null, loaded, [], caller.signal)).rejects.toBe(
      error,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('limits speculative reads when the first body fails slowly', async () => {
  const { loaded } = previewFixture(20);
  const error = Error('dropped');
  const stream = new ReadableStream({
    async pull(controller) {
      await delay(5);
      controller.error(error);
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (key) => new Response(key === url ? stream : 'ok')),
  );
  await expect(verifyBaReader(null, loaded, [])).rejects.toBe(error);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('releases a stalled stream even when its cancellation never settles', async () => {
  const { loaded } = previewFixture(6);
  const caller = new AbortController();
  const error = Error('left preview');
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const stream = new ReadableStream({ cancel });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (key) => new Response(key === url ? stream : 'ok')),
  );
  const result = verifyBaReader(null, loaded, [], caller.signal);
  await delay(0);
  expect(stream.locked).toBe(true);
  caller.abort(error);
  await expect(result).rejects.toBe(error);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(stream.locked).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('bounds preview streams and reads larger files alone between small files', async () => {
  const { loaded, files } = previewFixture(17);
  const large = new Uint8Array(1024 * 1024);
  const largeFiles = files.slice(7, 9);
  const largeUrls = new Set(largeFiles.map((item) => item.url));
  for (const item of largeFiles) {
    item.bytes = large.length;
    item.sha256 = createHash('sha256').update(large).digest('hex');
  }
  const active = new Set<string>();
  const requested: string[] = [];
  let peak = 0;
  vi.stubGlobal('fetch', async (key: string) => {
    requested.push(key);
    active.add(key);
    peak = Math.max(peak, active.size);
    if ([...active].some((url) => largeUrls.has(url)))
      expect(active.size).toBe(1);
    return new Response(
      new ReadableStream({
        async pull(controller) {
          await Promise.resolve();
          controller.enqueue(
            largeUrls.has(key) ? large : new TextEncoder().encode('ok'),
          );
          controller.close();
          active.delete(key);
        },
      }),
    );
  });
  expect(await verifyBaReader(null, loaded, [])).toBe(2 * large.length + 30);
  expect(requested).toEqual(files.map((f) => f.url));
  expect(peak).toBe(4);
});

it.each(['drop', 'damage', 'abort', 'oversize', 'html'] as const)(
  'stops scheduling and drains preview requests and bodies on %s',
  async (mode) => {
    const { loaded, files } = previewFixture(12);
    const caller = new AbortController();
    const error = Error('interrupted');
    let drained = 0;
    const pending = (oversize = false) =>
      new ReadableStream({
        start(controller) {
          if (oversize) controller.enqueue(new Uint8Array(3));
        },
        async cancel() {
          await delay(5);
          drained++;
        },
      });
    const request = vi.fn(async (key: string, { signal }: RequestInit) => {
      if (key === files[0].url) {
        await delay(0);
        if (mode === 'abort') {
          caller.abort(error);
          throw Error('fetch canceled');
        }
        if (mode === 'damage') return new Response('no');
        if (mode === 'oversize') return new Response(pending(true));
        if (mode === 'html')
          return new Response(pending(), {
            headers: { 'Content-Type': 'text/html' },
          });
        return new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(error);
            },
          }),
        );
      }
      if (key === files[1].url) {
        return new Promise<Response>((_, reject) => {
          signal!.addEventListener('abort', () =>
            setTimeout(() => {
              drained++;
              reject(Error('sibling fetch canceled'));
            }, 0),
          );
        });
      }
      return new Response(pending());
    });
    vi.stubGlobal('fetch', request);
    const result = verifyBaReader(null, loaded, [], caller.signal);
    const message = {
      damage: 'damaged file',
      oversize: 'wrong file size',
      html: 'missing file',
    };
    if (mode === 'drop' || mode === 'abort')
      await expect(result).rejects.toBe(error);
    else
      await expect(result).rejects.toThrow(message[mode] + ': ' + files[0].url);
    expect(request).toHaveBeenCalledTimes(4);
    expect(drained).toBe(mode === 'oversize' || mode === 'html' ? 4 : 3);
    expect(caller.signal.aborted).toBe(mode === 'abort');
  },
);

it('cancels a preflight in the middle of hashing a streamed file', async () => {
  const { cache, live } = readerFixture();
  const controller = new AbortController();
  const response = new Response(
    new ReadableStream({
      pull() {
        controller.abort();
      },
    }),
  );
  const match = cache.match.bind(cache);
  cache.match = async (key) => (key === url ? response : match(key));
  await expect(
    verifyBaReader(cache, live, inventory, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('blocks missing background names and missing renderer dictionaries', async () => {
  const { cache, data, live, program } = readerFixture();
  data.set(
    content.sceneUrl,
    Response.json({
      ...program,
      assets: { ...program.assets, backgrounds: { 1: { url } } },
    }),
  );
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'invalid background metadata: 1',
  );
  data.set(
    content.sceneUrl,
    Response.json({ ...program, assets: { ...program.assets, music: null } }),
  );
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'invalid asset map: music',
  );
});

it('plans corrected actor aliases before download on JP and Global', () => {
  const rows = [{ ScriptKr: '' }, { ScriptKr: '4;토키;00' }];
  for (const region of ['jp', 'gl'] as const) {
    const { assets } = planBaChapterAssets({
      region,
      group: 22250,
      rows,
      characters: [],
      mediaCatalog: [],
      bundleCatalog: [],
    });
    expect(assets.characters['토키 모드 1']).toBeDefined();
    expect(assets.characters['토키']).toBeUndefined();
    expect(rows[1].ScriptKr).toEqual('4;토키;00');
  }
});

it('requires all declared command rows and actor references even after the final passage', async () => {
  const { cache, data, live, story, program, row } = readerFixture();
  data.set(
    content.url,
    Response.json({ ...story, coverage: { sourceRows: 2 } }),
  );
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'scene rows are missing',
  );
  program.steps[1].rows.push({ ...row, row: 1, ScriptKr: '1;missing;00' });
  data.set(content.sceneUrl, Response.json(program));
  await expect(verifyBaReader(cache, live, inventory)).rejects.toThrow(
    'Character missing',
  );
});

it('reports the same missing cue once across planning, compilation and preflight', async () => {
  const { cache, data, live, program } = readerFixture();
  const warn = vi.fn();
  Object.assign(program.steps[0].rows[0], { Sound: 'SE_Test' });
  data.set(
    content.sceneUrl,
    Response.json({
      ...program,
      diagnostics: [
        { code: 'missing-sound', row: 0, detail: 'Missing BA Sound: SE_Test' },
        { code: 'missing-sound', detail: 'Unresolved sound: SE_Test' },
        { code: 'unknown-expression', row: 0, detail: 'Unknown expression 06' },
      ],
      warnings: [
        { row: 0, expression: '06', reason: 'Keeping previous expression' },
      ],
    }),
  );
  await verifyBaReader(cache, live, inventory, undefined, warn);
  expect(warn).toHaveBeenCalledWith([
    'Missing BA Sound: SE_Test',
    'Unknown expression 06',
  ]);
});

it('only accepts explicitly omitted community art, never a missing installed texture or story file', async () => {
  vi.stubGlobal('location', { href: 'http://localhost/' });
  const { data, cache } = fixture();
  const texture =
    '/private/ba-jp/shared/media/effects/underfire-reference/fire2.png';
  const missing = '/private/ba-jp/shared/media/other.png';
  const withArt = { ...episode, assets: [...episode.assets, texture] };
  await expect(verifyBaInstallation(cache, withArt, inventory)).rejects.toThrow(
    texture,
  );
  data.set(
    content.sceneUrl,
    Response.json({ ...scene, omittedReferenceArt: [texture, missing] }),
  );
  await verifyBaInstallation(cache, withArt, inventory);
  await expect(
    verifyBaInstallation(
      cache,
      { ...withArt, assets: [...withArt.assets, missing] },
      inventory,
    ),
  ).rejects.toThrow(missing);
  await expect(
    verifyBaInstallation(cache, withArt, [...inventory, texture]),
  ).rejects.toThrow(texture);
});
