import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Episode } from '../model';
import { importDynamicBaChapter, type DynamicBaImportOptions } from './ba-live';
import * as ba from './ba';
import * as catalog from './user-catalog';

const { SourceDownloader } = createRequire(import.meta.url)(
  '../../desktop/source-downloader.cjs',
);
const install = vi.fn(async (_plan: unknown) => ({ installationFiles: [] }));

const root = 'https://prod-clientpatch.bluearchiveyostar.com/test';
const media = root + '/MediaResources/Catalog/MediaCatalog.json';
const legacy = root + '/Android/bundleDownloadInfo.json';
const packing = root + '/Android_PatchPack/BundlePackingInfo.json';
const bundles = {
  FullPatchPacks: [
    {
      PackName: 'test.zip',
      PackSize: 123,
      Crc: 45,
      BundleFiles: [
        { Name: 'arona_spr.bundle' },
        { Name: 'arona_spr-textassets-2026-01-01.bundle' },
      ],
    },
  ],
};
function backgrounds(crc = 10) {
  return { Table: { bg: { path: 'BG.jpg', Bytes: 1, Crc: crc } } };
}

function recipe(id: string): catalog.BaLiveRecipe {
  return {
    kind: 'ba-live',
    episodeId: id,
    group: Number(id),
    region: 'jp',
    gameVersion: '1',
    resourceBaseUrl: root,
    mediaCatalogUrl: media,
    contentUrl: '',
    sceneUrl: '',
    cachedSource: {
      GroupId: Number(id),
      content: [{ BGName: 1, ScriptKr: '', TextJp: id }],
    },
    cachedCharacters: { DataList: [] },
    cachedTables: { backgrounds: [{ Name: 1, BGFileName: 'BG' }] },
  };
}

function chapter(
  id: number,
  options: DynamicBaImportOptions = {},
  signal = new AbortController().signal,
  files?: File[],
) {
  return importDynamicBaChapter(
    { id: String(id) } as Episode,
    files,
    signal,
    () => {},
    options,
  );
}

beforeEach(() => {
  vi.spyOn(ba, 'installBaRecipe').mockImplementation(install);
  vi.spyOn(catalog, 'getDynamicRecipe').mockImplementation(recipe);
  install.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function desktop() {
  const downloader = new SourceDownloader('unused', []);
  const cancelDownloads = vi.fn(() => downloader.cancel());
  vi.stubGlobal('window', {
    onlystoryDesktop: {
      prepareCatalogAsset: vi.fn(),
      fetchAllowlisted: downloader.fetchAllowlisted.bind(downloader),
      cancelDownloads,
    },
  });
  return cancelDownloads;
}

it('shares one desktop pair across the queue and refreshes the same URLs on the next import', async () => {
  desktop();
  vi.mocked(catalog.getDynamicRecipe).mockImplementation((id) => ({
    ...recipe(id),
    bundleCatalogUrl: legacy,
    cachedCharacters: {
      DataList: [{ NameKR: 'Actor', SpinePrefabName: 'CharacterSpine_arona' }],
    },
    cachedSource: {
      GroupId: Number(id),
      content: [{ BGName: 1, ScriptKr: '1;Actor;01', TextJp: id }],
    },
  }));
  let crc = 10;
  const fetch = vi.fn(async (url: string) =>
    Response.json(url === media ? backgrounds(crc) : bundles),
  );
  vi.stubGlobal('fetch', fetch);
  await Promise.all(Array.from({ length: 24 }, (_, id) => chapter(id)));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([media, packing]);
  expect(install).toHaveBeenCalledTimes(24);
  // Planning a partial split plus a combined model must never append parts
  // to the next chapter's shared bundle index.
  for (const [plan] of install.mock.calls) {
    expect(plan).toMatchObject({
      models: [
        {
          parts: [
            { member: 'arona_spr.bundle' },
            { member: 'arona_spr-textassets-2026-01-01.bundle' },
          ],
        },
      ],
    });
  }
  crc++;
  await chapter(25);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    media,
    packing,
    media,
    packing,
  ]);
  expect(install.mock.calls.at(-1)?.[0]).toMatchObject({
    group: 25,
    inputs: [{ crc: '11' }, { crc: '45' }],
  });
});

it.each([
  { gameVersion: '2' },
  { region: 'gl' as const },
  { resourceBaseUrl: root + '2' },
  { excelDbCrc: '42' },
  { mediaCatalogUrl: root + '/other.json' },
  { schemaVersion: '2' },
])('separates revision metadata %o', async (change) => {
  vi.mocked(catalog.getDynamicRecipe).mockImplementation((id) =>
    id === '1' ? recipe(id) : { ...recipe(id), ...change },
  );
  const fetchImpl = vi.fn(async () => Response.json(backgrounds()));
  await Promise.all([chapter(1, { fetchImpl }), chapter(2, { fetchImpl })]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('starts a fresh batch while an earlier installation is still running', async () => {
  let finish!: () => void;
  install.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ installationFiles: [] });
      }),
  );
  const fetchImpl = vi
    .fn(async () => Response.json(backgrounds(12)))
    .mockResolvedValueOnce(Response.json(backgrounds(11)));
  const first = chapter(1, { fetchImpl });
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  try {
    await chapter(2, { fetchImpl });
    expect(install.mock.calls[1][0]).toMatchObject({ inputs: [{ crc: '12' }] });
  } finally {
    finish();
    await first;
  }
});

it('isolates transports and local files within the same queue', async () => {
  const a = vi.fn(async () => Response.json(backgrounds(12)));
  const b = vi.fn(async () => Response.json(backgrounds(13)));
  await Promise.all([
    chapter(1, { fetchImpl: a }),
    chapter(2, { fetchImpl: b }),
    chapter(3, { fetchImpl: b }, undefined, [new File(['1'], 'BG.jpg')]),
  ]);
  expect(a).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledTimes(1);
  expect(install.mock.calls.map((call) => call[0])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        group: 1,
        inputs: [expect.objectContaining({ crc: '12' })],
      }),
      expect.objectContaining({
        group: 2,
        inputs: [expect.objectContaining({ crc: '13' })],
      }),
      expect.objectContaining({
        group: 3,
        inputs: [expect.objectContaining({ url: 'local://BG.jpg' })],
      }),
    ]),
  );
});

it('releases a canceled desktop reader immediately without canceling its peer', async () => {
  const cancel = desktop();
  let finish!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const stop = new AbortController();
  const first = chapter(1, {}, stop.signal);
  const second = chapter(2);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  stop.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).not.toHaveBeenCalled();
  finish(Response.json(backgrounds()));
  await second;
  expect(fetch).toHaveBeenCalledOnce();
  expect(install).toHaveBeenCalledTimes(1);
});

it('discards a late desktop response when the last reader cancels', async () => {
  const cancel = desktop();
  let finish!: (response: Response) => void;
  const fetch = vi
    .fn(async () => Response.json(backgrounds(20)))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal('fetch', fetch);
  const a = new AbortController(),
    b = new AbortController();
  const pending = Promise.allSettled([
    chapter(1, {}, a.signal),
    chapter(2, {}, b.signal),
    chapter(3),
  ]);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  a.abort();
  b.abort();
  expect((await pending).map((r) => r.status)).toEqual([
    'rejected',
    'rejected',
    'fulfilled',
  ]);
  finish(Response.json(backgrounds(10)));
  expect(cancel).not.toHaveBeenCalled();
  expect(install).toHaveBeenCalledTimes(1);
  expect(install.mock.calls[0][0]).toMatchObject({
    group: 3,
    inputs: [{ crc: '20' }],
  });
});

it('aborts the transport only after the last reader leaves and allows a queued retry', async () => {
  let shared!: AbortSignal;
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async (_, init) => {
      shared = init!.signal!;
      return new Promise((_, reject) =>
        shared.addEventListener('abort', () => reject(shared.reason)),
      );
    })
    .mockImplementation(async () => Response.json(backgrounds()));
  const a = new AbortController(),
    b = new AbortController();
  const pending = Promise.allSettled([
    chapter(1, { fetchImpl }, a.signal),
    chapter(2, { fetchImpl }, b.signal),
    chapter(3, { fetchImpl }),
  ]);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  a.abort();
  b.abort();
  expect((await pending).map((r) => r.status)).toEqual([
    'rejected',
    'rejected',
    'fulfilled',
  ]);
  expect(shared.aborted).toBe(true);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it.each(['drop', 'empty', 'malformed', 'http'])(
  'discards a failed desktop read (%s) before queued chapters retry',
  async (failure) => {
    desktop();
    const fetch = vi
      .fn(async () => Response.json(backgrounds()))
      .mockImplementationOnce(async () => {
        if (failure === 'empty') return Response.json({});
        if (failure === 'http') return new Response('', { status: 503 });
        if (failure === 'malformed') return new Response('{');
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"Table":'));
              controller.error(Error('disconnected'));
            },
          }),
        );
      });
    vi.stubGlobal('fetch', fetch);
    const result = await Promise.allSettled([
      chapter(1),
      chapter(2),
      chapter(3),
      chapter(4),
    ]);
    expect(result.map((r) => r.status)).toEqual([
      'rejected',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledTimes(2);
  },
);

it('retries the preferred packing index after a legacy fallback', async () => {
  vi.mocked(catalog.getDynamicRecipe).mockImplementation((id) => ({
    ...recipe(id),
    cachedSource: {
      GroupId: Number(id),
      content: [{ ScriptKr: '', TextJp: id }],
    },
    mediaCatalogUrl: undefined,
    bundleCatalogUrl: legacy,
  }));
  const fetchImpl = vi
    .fn(async (url: RequestInfo | URL) =>
      Response.json(
        url === legacy
          ? { BundleFiles: [{ Name: 'test.bundle', Size: 123, Crc: 1 }] }
          : bundles,
      ),
    )
    .mockResolvedValueOnce(new Response('', { status: 404 }));
  await Promise.all([1, 2, 3, 4].map((id) => chapter(id, { fetchImpl })));
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    packing,
    legacy,
    packing,
  ]);
});

it('keeps selected movie audio local and identifies it by content, without relaxing online verification', async () => {
  desktop();
  vi.mocked(catalog.getDynamicRecipe).mockImplementation((id) => ({
    ...recipe(id),
    cachedSource: {
      GroupId: Number(id),
      content: [{ ScriptKr: '#video;Scenario/Main/Test_Video', TextJp: '' }],
    },
  }));
  const Table = Object.fromEntries(
    ['Video.mp4', 'Sound.ogg'].map((suffix, i) => [
      suffix,
      { path: 'Scenario/Main/Test_' + suffix, Bytes: 8, Crc: i + 1 },
    ]),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ Table })),
  );
  for (const suffix of ['one', 'two']) {
    const track = new File(['OggS' + suffix], 'Test_Sound.ogg');
    await chapter(9, { movieSoundtracks: [track] });
    expect(install).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requireComplete: true,
        inputs: [
          expect.objectContaining({
            role: 'video-sound',
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
          expect.objectContaining({
            role: 'video',
            url: expect.stringMatching(/^https:/),
          }),
        ],
        outputs: [expect.objectContaining({ input: 1, soundInput: 0 })],
      }),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ supplements: new Map([[0, track]]) }),
    );
  }
  expect(install.mock.calls[0][0]).not.toEqual(install.mock.calls[1][0]);
  await expect(
    chapter(9, { movieSoundtracks: [new File(['OggS'], 'other.ogg')] }),
  ).rejects.toThrow('Test_Sound.ogg');
  await expect(
    chapter(9, { movieSoundtracks: [new File(['bad'], 'Test_Sound.ogg')] }),
  ).rejects.toThrow('Invalid Ogg');
  expect(install).toHaveBeenCalledTimes(2);
});
