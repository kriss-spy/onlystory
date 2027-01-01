import { zipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { episodes } from '../fixtures';
import {
  clearGfl1SessionCaches,
  downloadDynamicGfl1Chapter,
  GFL1_CDN_BASE,
  GFL1_CN_DATA_BASE,
} from './gfl1-live';
import type { DesktopCatalogAssetSpec, SourceFetchOptions } from './providers';

vi.mock('unity-asset-reader', () => ({
  load: (bytes: Uint8Array) => ({
    objects: [
      {
        type: 49,
        read: () => ({
          m_Name: 'AudioTemplate',
          m_Script: `AudioBGM|Theme|${bytes[0] === 1 ? 'UsTrack' : 'CnTrack'}|BGM`,
        }),
      },
    ],
    assets: () =>
      (bytes[0] === 6 ? [4, 5] : [bytes[0]]).map((id) => ({
        name: ['', '', '', 'Hall', 'Garden', 'Roof'][id],
        pathId: BigInt(id),
        reader: { read: () => ({ imageData: Uint8Array.of(id) }) },
      })),
  }),
}));
vi.mock('./gfl1/cri-acb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gfl1/cri-acb')>()),
  extractAcbStreams: (bytes: Uint8Array) =>
    new Map([
      [bytes[0] === 7 ? 'UsTrack' : 'CnTrack', { format: 'adx', bytes }],
    ]),
}));
vi.mock('./ba/worker-pool', () => ({
  getBaWorkerPool: () => ({
    runTask: async ({ texture }: { texture: { imageData: Uint8Array } }) => ({
      png: texture.imageData,
      sha256: String(texture.imageData[0]).repeat(64),
    }),
  }),
}));

const cnBase = 'https://gf-cn.cdn.sunborngame.com/pc3080/';
const bank = (id: number) =>
  new Uint8Array(zipSync({ 'music.acb': Uint8Array.of(id) }));
const hash = (id: number) => String(id).repeat(40);
function bundle(resname: string, id: number, ...names: string[]) {
  return {
    resname,
    assetBundleName: names.length
      ? 'resource_avgtexture_' + resname
      : 'asset_textes',
    assetAllRes: names.map((resName) => ({ resName })),
    sizeCompress: id,
    fileHashs: [hash(id)],
  };
}

function fixture() {
  const us = {
    resUrl: GFL1_CDN_BASE,
    BaseAssetBundles: [
      bundle('usTemplate', 1),
      bundle('usHall', 3, 'Hall.png'),
      bundle('usOutside', 6, 'Garden.png', 'Roof.png'),
    ],
    bytesData: [
      {
        ...bundle('usBank', 7),
        sizeCompress: bank(7).length,
        fileName: 'UsTrack.acb',
      },
    ],
  };
  const cn = {
    resUrl: cnBase.replace('https:', 'http:'),
    BaseAssetBundles: [
      bundle('cnTemplate', 2),
      bundle('cnHall', 3, 'Hall.png'),
      bundle('cnGarden', 4, 'Garden.png'),
      bundle('cnRoof', 5, 'Roof.png'),
    ],
    bytesData: [
      {
        ...bundle('cnBank', 8),
        sizeCompress: bank(8).length,
        fileName: 'CnTrack.acb',
      },
    ],
  };
  const files = new Map<string, Response>();
  const cache = {
    match: async (url: string) => files.get(url)?.clone(),
    put: async (url: string, response: Response) => {
      files.set(url, response);
    },
  } as unknown as Cache;
  const github = vi.fn(async (url: string, options?: SourceFetchOptions) => {
    const text = url.endsWith('resdata_no_hash.json')
      ? JSON.stringify(url.startsWith(GFL1_CN_DATA_BASE) ? cn : us)
      : url.endsWith('profiles.txt')
        ? 'black\nHall\nGarden\nRoof'
        : '()||<BIN>1</BIN><BGM>Theme</BGM>:Hello!\n()||<BIN>2</BIN>:Two\n()||<BIN>3</BIN>:Three';
    const validate = options!.validate!;
    expect(() =>
      validate(new TextEncoder().encode('<html>Unavailable</html>'), false),
    ).toThrow();
    const bytes = new TextEncoder().encode(text);
    await validate(bytes, true);
    return { bytes, status: 200, contentType: 'text/plain' };
  });
  const blocked = new Set(['usOutside.ab']);
  const read = vi.fn(async (spec: DesktopCatalogAssetSpec) => {
    if (blocked.has(spec.filename!))
      throw new Error(`Network error (${new URL(spec.url).hostname}): timeout`);
    if (spec.filename?.endsWith('.dat'))
      return bank(spec.url.startsWith(cnBase) ? 8 : 7);
    return new Uint8Array(spec.bytes).fill(spec.bytes);
  });
  const run = (signal = new AbortController().signal) =>
    downloadDynamicGfl1Chapter(
      { ...episodes.find((e) => e.game === 'gfl1')!, id: 'gfl1-test' },
      cache,
      signal,
      undefined,
      {
        desktopFetch: github,
        readCatalogAsset: read,
        convertAudio: async (_, bytes) => bytes,
      },
    );
  return { run, us, cn, files, github, blocked, read };
}

beforeEach(() => {
  vi.stubGlobal('window', { onlystoryDesktop: { platform: 'android' } });
});
afterEach(() => {
  clearGfl1SessionCaches();
  vi.unstubAllGlobals();
});

it('re-resolves split bundles and regional audio without downloading completed US images again', async () => {
  const { run, read, github } = fixture();
  const files = await run();
  expect(files.filter((url) => url.endsWith('.png'))).toHaveLength(3);
  expect(files.filter((url) => url.endsWith('.ogg'))).toHaveLength(1);
  expect(read.mock.calls.map(([spec]) => spec)).toMatchObject([
    { url: GFL1_CDN_BASE + 'usTemplate.ab', bytes: 1, sha1: hash(1) },
    { url: GFL1_CDN_BASE + 'usHall.ab', bytes: 3, sha1: hash(3) },
    { url: GFL1_CDN_BASE + 'usOutside.ab', bytes: 6, sha1: hash(6) },
    { url: cnBase + 'cnTemplate.ab', bytes: 2, sha1: hash(2) },
    { url: cnBase + 'cnGarden.ab', bytes: 4, sha1: hash(4) },
    { url: cnBase + 'cnRoof.ab', bytes: 5, sha1: hash(5) },
    { url: cnBase + 'cnBank.dat', bytes: bank(8).length, sha1: hash(8) },
  ]);
  expect(github).toHaveBeenCalledTimes(4);
});

it('rejects an invalid US manifest, and rejects a cross-region CDN or a bad CN checksum', async () => {
  const { run, read, us, cn } = fixture();
  us.BaseAssetBundles[0].fileHashs = [];
  cn.resUrl = GFL1_CDN_BASE;
  await expect(run()).rejects.toThrow(/Invalid GFL1 cn resource manifest/);
  cn.resUrl = cnBase;
  cn.BaseAssetBundles[0].fileHashs = ['invalid'];
  await expect(run()).rejects.toThrow(/checksum/);
  expect(read).not.toHaveBeenCalled();
  cn.BaseAssetBundles[0].fileHashs = [hash(2)];
  await run();
  expect(read.mock.calls.every(([spec]) => spec.url.startsWith(cnBase))).toBe(
    true,
  );
});

it('keeps the error host and reuses successful files on a retry after switching networks', async () => {
  const { run, blocked, read, files } = fixture();
  blocked.add('cnGarden.ab');
  await expect(run()).rejects.toThrow(
    'Network error (gf-cn.cdn.sunborngame.com)',
  );
  expect([...files.keys()].some((url) => url.includes('/stories/'))).toBe(
    false,
  );
  blocked.clear();
  await run();
  expect(
    read.mock.calls
      .map(([spec]) => spec.filename)
      .filter((file) => file === 'usHall.ab'),
  ).toHaveLength(1);
  expect(read.mock.calls.at(-1)?.[0].url).toBe(GFL1_CDN_BASE + 'usBank.dat');
});

it('does not install a partial story when a failed US bundle has no CN counterpart', async () => {
  const { run, cn } = fixture();
  cn.BaseAssetBundles.pop();
  await expect(run()).rejects.toThrow(
    'Network error (gfus-cdn.sunborngame.com)',
  );
});

it('does not start a regional fallback after native cancellation', async () => {
  const { run, read, github } = fixture();
  read.mockRejectedValueOnce(
    Object.assign(new Error('Download cancelled.'), { code: 'ABORTED' }),
  );
  await expect(run()).rejects.toMatchObject({ code: 'ABORTED' });
  expect(
    github.mock.calls.some(([url]) => url.startsWith(GFL1_CN_DATA_BASE)),
  ).toBe(false);
});

it('uses the verified file bridge for a large Android background and recovers a short local read via CN', async () => {
  const { run, read, us } = fixture();
  const bytes = 114_436_343;
  us.BaseAssetBundles[2].sizeCompress = bytes;
  const prepare = vi.fn(async () => ({
    kind: 'url' as const,
    url: 'https://localhost/original.bin',
    verified: true as const,
    bytes,
    sha256: 'a'.repeat(64),
  }));
  window.onlystoryDesktop!.prepareCatalogAsset = prepare;
  vi.stubGlobal('fetch', async () => new Response(Uint8Array.of(6)));
  const files = await run();
  expect(prepare).toHaveBeenCalledWith({
    filename: 'usOutside.ab',
    url: GFL1_CDN_BASE + 'usOutside.ab',
    sha1: hash(6),
    bytes,
  });
  expect(read.mock.calls.map(([spec]) => spec.filename)).toEqual([
    'usTemplate.ab',
    'usHall.ab',
    'cnTemplate.ab',
    'cnGarden.ab',
    'cnRoof.ab',
    'cnBank.dat',
  ]);
  expect(files.filter((url) => url.endsWith('.png'))).toHaveLength(3);
  expect(files.filter((url) => url.endsWith('.ogg'))).toHaveLength(1);
});
