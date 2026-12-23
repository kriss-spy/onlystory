import { describe, expect, it, vi } from 'vitest';
import { fetchBaBundleCatalog, parseBaBundleCatalog } from './ba-live';
import { DEFAULT_BA_ENDPOINTS } from './ba-config';
import sources from './ba/sources.json' with { type: 'json' };

const root = DEFAULT_BA_ENDPOINTS.jp.resourceBaseUrl!;
const legacy = root + '/Android/bundleDownloadInfo.json';
const packing = root + '/Android_PatchPack/BundlePackingInfo.json';
const member =
  'assets-_mx-spinecharacters-arona_spr-_mxdependency-textures-2025-07-02_assets_all_123.bundle';
const pack = {
  PackName: 'FullPatch_091.zip',
  PackSize: 52495773,
  Crc: 44824167,
  BundleFiles: [{ Name: member, Size: 100, Crc: 99 }],
};

describe('live Blue Archive bundle catalog', () => {
  it('resolves ZIP members using pack checksums for full and update archives', () => {
    const update = {
      ...pack,
      PackName: 'UpdatePatch_v4_001.zip',
      Crc: 3876543210,
    };
    const entries = parseBaBundleCatalog(
      {
        FullPatchPacks: [
          pack,
          { ...pack, Crc: null },
          { ...pack, PackName: '../invalid.zip' },
        ],
        UpdatePacks: [update],
      },
      root,
    );
    expect(entries).toEqual(
      [pack, update].map(({ PackName, PackSize, Crc }) => ({
        path: 'Bundle/' + PackName,
        name: PackName,
        url: root + '/Android_PatchPack/' + PackName,
        memberPaths: [member],
        bytes: PackSize,
        crc: String(Crc),
        assetType: 'bundle',
      })),
    );
  });

  it('uses the live packing index for an existing recipe before trying its older URL', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ FullPatchPacks: [pack] }),
    );
    const entries = await fetchBaBundleCatalog(
      root,
      legacy,
      new AbortController().signal,
      { fetchImpl },
    );
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      packing,
      expect.anything(),
    );
    expect(entries[0]?.name).toBe(pack.PackName);
    expect(entries[0]?.pinnedId).toBeUndefined();
  });

  it('retains loose Unity bundle support when the packing index is missing', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      url === legacy
        ? Response.json({ BundleFiles: pack.BundleFiles })
        : new Response('', { status: 404 }),
    );
    const entries = await fetchBaBundleCatalog(
      root,
      legacy,
      new AbortController().signal,
      { fetchImpl },
    );
    expect(entries).toMatchObject([
      { url: root + '/Android/' + member, bytes: 100, crc: '99' },
    ]);
  });

  it('uses the pinned character packs only for the same official resource root', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 403 }));
    const signal = new AbortController().signal;
    const entries = await fetchBaBundleCatalog(root, legacy, signal, {
      fetchImpl,
    });
    expect(
      entries.some((entry) =>
        entry.memberPaths?.some((m) => m.includes('arona_spr-')),
      ),
    ).toBe(true);
    for (const entry of entries) {
      expect(
        sources.find((source) => source.id === entry.pinnedId),
      ).toMatchObject({
        url: entry.url,
        bytes: entry.bytes,
        crc: entry.crc,
        filename: entry.name,
      });
    }
    const other = root + '-next';
    expect(
      await fetchBaBundleCatalog(
        other,
        other + '/Android/bundleDownloadInfo.json',
        signal,
        { fetchImpl },
      ),
    ).toEqual([]);
    fetchImpl.mockClear();
    const custom = root + '/Custom/BundlePackingInfo.json';
    expect(
      await fetchBaBundleCatalog(root, custom, signal, { fetchImpl }),
    ).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      custom,
      expect.anything(),
    );
    expect(
      parseBaBundleCatalog({ FullPatchPacks: [pack] }, root, custom)[0]?.url,
    ).toBe(root + '/Custom/' + pack.PackName);
  });
});
