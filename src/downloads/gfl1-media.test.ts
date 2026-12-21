import { expect, it, vi } from 'vitest';
import { episodes } from '../fixtures';
import {
  clearGfl1SessionCaches,
  downloadDynamicGfl1Chapter,
} from './gfl1-live';
import type { DesktopCatalogAssetSpec } from './providers';

vi.mock('unity-asset-reader', () => ({
  load: () => ({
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

it('passes the compressed GFL1 checksums and resolves a binary template to a per-track bank across restarts', async () => {
  const story = {
    ...episodes.find((e) => e.game === 'gfl1')!,
    id: 'gfl1-install-test',
  };
  const files = new Map<string, Response>();
  const cache = {
    match: async (url: string) => files.get(url)?.clone(),
    put: async (url: string, body: Response) => {
      files.set(url, body);
    },
  } as unknown as Cache;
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
