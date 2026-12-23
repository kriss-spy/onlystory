import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import {
  Animation,
  SkeletonBinary,
  SkeletonData,
} from '@esotericsoftware/spine-webgl';
import { importDynamicBaChapter } from './ba-live';
import * as catalog from './user-catalog';
import type { Episode } from '../model';
import { run } from './ba/worker.mjs';

// Run the importer and the actual worker in-process, substituting tiny assets
// for the original Unity files. Keep ZIP extraction, atlas parsing and PNG output.
vi.mock('./ba/worker-pool', () => ({
  getBaWorkerPool: () => ({ runChapter: run }),
}));
vi.mock('unity-asset-reader-texture', () => ({
  initTexture: async () => {},
  decodeImage: async () => ({
    width: 1,
    height: 1,
    rgba: Uint8Array.of(1, 2, 3, 255),
  }),
}));
vi.mock('unity-asset-reader', () => ({
  load: (bytes: Uint8Array) => ({
    assets: (type: string) => {
      if (type === 'TextAsset' && bytes[0] & 1)
        return [
          {
            name: 'Arona_spr.skel',
            data: { bytes: Uint8Array.of(99, 42, 100).subarray(1, 2) },
          },
          {
            name: 'Arona_spr.atlas',
            data: {
              bytes: new TextEncoder().encode(
                'Arona_spr.png\nsize: 1,1\n\nArona_spr_2.png\nsize: 1,1\n',
              ),
            },
          },
        ];
      if (type === 'Texture2D' && bytes[0] & 2)
        return [{ name: 'arona_spr' }, { name: 'arona_spr_2' }];
      return [];
    },
  }),
}));

const group = 990099;
const prefix = '/private/ba-live/' + group;
const episode = {
  id: 'ba-jp-' + group,
  content: { url: prefix + '/chapter.json', sceneUrl: prefix + '/scene.json' },
} as Episode;
const root = 'https://prod-clientpatch.bluearchiveyostar.com/test';
const stem = 'assets-_mx-spinecharacters-arona_spr-_mx';
const text = stem + 'dependency-textassets-2026-01-01.bundle';
const textures = stem + 'dependency-textures-2026-01-01.bundle';
const files = new Map<string, Response>();

beforeEach(() => {
  files.clear();
  vi.stubGlobal('caches', {
    open: async () => ({
      put: async (url: string, response: Response) => files.set(url, response),
      match: async (url: string) => files.get(url)?.clone(),
      delete: async (url: string) => files.delete(url),
    }),
  });
  vi.spyOn(SkeletonBinary.prototype, 'readSkeletonData').mockImplementation(
    (bytes) => {
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.byteOffset ||
        bytes.buffer.byteLength !== 1 ||
        bytes[0] !== 42
      )
        throw Error('Expected an exact skeleton buffer');
      const data = new SkeletonData();
      data.animations.push(new Animation('01', [], 0));
      return data;
    },
  );
  vi.spyOn(catalog, 'getDynamicRecipe').mockReturnValue({
    kind: 'ba-live',
    episodeId: episode.id,
    group,
    region: 'jp',
    contentUrl: episode.content!.url,
    sceneUrl: episode.content!.sceneUrl!,
    resourceBaseUrl: root,
    bundleCatalogUrl: root + '/Android/bundleDownloadInfo.json',
    cachedSource: {
      GroupId: group,
      content: [
        {
          GroupId: group,
          SelectionGroup: 0,
          ScriptKr: '1;아로나;01;Hello\n2;통신아로나;01',
          TextJp: 'こんにちは',
        },
      ],
    },
    cachedCharacters: {
      DataList: [
        {
          NameKR: '아로나',
          NameJP: 'アロナ',
          SpinePrefabName: 'CharacterSpine_arona',
        },
        {
          NameKR: '통신아로나',
          NameJP: 'アロナ',
          Shape: 'Signal',
          SpinePrefabName: 'CharacterSpine_aronaND',
        },
      ],
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function checkInstalled(installed: string[]) {
  const scene = await files.get(episode.content!.sceneUrl!)!.json();
  const base = prefix + '/media/characters/arona_spr/';
  const actor = scene.assets.characters['아로나'];
  expect(actor).toMatchObject({
    skeleton: base + 'arona_spr.skel',
    atlas: base + 'arona_spr.atlas',
    pages: [base + 'Arona_spr.png', base + 'Arona_spr_2.png'],
    expressionNames: ['01'],
  });
  expect(scene.assets.characters['통신아로나']).toMatchObject({
    ...actor,
    signal: true,
  });
  expect(SkeletonBinary.prototype.readSkeletonData).toHaveBeenCalledTimes(1);
  expect(scene.assets.files).toHaveLength(4);
  for (const url of [actor.skeleton, actor.atlas, ...actor.pages]) {
    expect(installed).toContain(url);
    expect(files.has(url)).toBe(true);
  }
  expect(files.get(actor.pages[0])?.headers.get('Content-Type')).toBe(
    'image/png',
  );
}

it('installs one complete model for two aliases from a local ZIP and loose bundle', async () => {
  const originals = [
    new File(
      [zipSync({ ['nested/' + text]: Uint8Array.of(1) })],
      'FullPatch_001.zip',
    ),
    new File([Uint8Array.of(2)], textures),
  ];
  await checkInstalled(
    await importDynamicBaChapter(
      episode,
      originals,
      new AbortController().signal,
      () => {},
    ),
  );
});

it('downloads the verified pack only once and extracts its combined character bundle', async () => {
  const member = stem + 'prolog-2026-01-01.bundle';
  const bytes = zipSync({ [member]: Uint8Array.of(3) });
  const prepareCatalogAsset = vi.fn(async () => ({
    kind: 'bytes' as const,
    bytes,
    sha256: 'test',
    verified: true as const,
  }));
  const installed = await importDynamicBaChapter(
    episode,
    undefined,
    new AbortController().signal,
    () => {},
    {
      fetchImpl: async () =>
        Response.json({
          FullPatchPacks: [
            {
              PackName: 'FullPatch_001.zip',
              PackSize: bytes.length,
              Crc: 123,
              BundleFiles: [{ Name: member }],
            },
          ],
        }),
      prepareCatalogAsset,
    },
  );
  expect(prepareCatalogAsset).toHaveBeenCalledExactlyOnceWith({
    url: root + '/Android_PatchPack/FullPatch_001.zip',
    filename: 'FullPatch_001.zip',
    bytes: bytes.length,
    crc: '123',
  });
  await checkInstalled(installed);
});

it('keeps dialogue readable without publishing an incomplete character', async () => {
  const installed = await importDynamicBaChapter(
    episode,
    [new File([Uint8Array.of(1)], text)],
    new AbortController().signal,
    () => {},
  );
  const scene = await files.get(episode.content!.sceneUrl!)!.json();
  expect(scene.assets.characters['아로나'].invisible).toBe(true);
  expect(scene.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'missing-character-model' }),
  );
  expect(installed.some((url) => url.includes('/characters/'))).toBe(false);
  expect(scene.steps[0].rows[0].TextJp).toBe('こんにちは');
});
