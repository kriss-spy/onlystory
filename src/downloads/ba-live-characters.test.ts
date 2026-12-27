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
      if (type === 'AudioClip' && bytes[0] === 4)
        return [{ name: 'SE_Cartoon_02', data: { audioData: bytes } }];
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

it.each([true, false])(
  'uses JP media paths and commits only complete downloads (transfer succeeds: %s)',
  async (success) => {
    const recipe = catalog.getDynamicRecipe(episode.id)!;
    if (recipe.kind !== 'ba-live') throw Error('Expected live recipe');
    recipe.mediaCatalogUrl = root + '/MediaResources/Catalog/MediaCatalog.json';
    recipe.bundleCatalogUrl = undefined;
    recipe.cachedTables = {
      backgrounds: [{ Name: 1, BGFileName: 'UIs/BG_Test' }],
      bgm: [{ Id: 242, Path: 'Audio/BGM/Theme_242' }],
    };
    Object.assign(recipe.cachedSource!.content[0], {
      BGName: 1,
      BGMId: 242,
      Sound: 'SE_Test',
      VoiceJp: 'JP_Test',
    });
    const entry = (path: string) => ({
      path,
      FileName: path.split('\\').at(-1),
      Bytes: 1,
      Crc: 123,
    });
    const prepareCatalogAsset = vi.fn(async ({ url }: { url: string }) => {
      if (!success && url.endsWith('.ogg')) throw Error('Transfer interrupted');
      return {
        kind: 'bytes' as const,
        bytes: Uint8Array.of(1),
        sha256: 'fixture',
        verified: true as const,
      };
    });
    const installation = importDynamicBaChapter(
      episode,
      undefined,
      new AbortController().signal,
      () => {},
      {
        fetchImpl: async () =>
          Response.json({
            Table: {
              'uis/bg_test': entry('Prologue\\UIs\\BG_Test.jpg'),
              'audio/bgm/theme_242': entry(
                'GameData\\Audio\\BGM\\Theme_242.ogg',
              ),
              'audio/sfx/se_test': entry('GameData\\Audio\\SFX\\SE_Test.ogg'),
              'audio/voc_jp/jp_test': entry(
                'GameData\\Audio\\VOC_JP\\JP_Test.ogg',
              ),
            },
          }),
        prepareCatalogAsset,
      },
    );
    if (!success) {
      await expect(installation).rejects.toThrow('Transfer interrupted');
      expect(files.has(episode.content!.sceneUrl!)).toBe(false);
      expect(files.size).toBe(0);
      return;
    }
    const installed = await installation;
    expect(prepareCatalogAsset.mock.calls.map(([spec]) => spec.url)).toEqual([
      root + '/MediaResources/Prologue/UIs/BG_Test.jpg',
      root + '/MediaResources/GameData/Audio/BGM/Theme_242.ogg',
      root + '/MediaResources/GameData/Audio/SFX/SE_Test.ogg',
      root + '/MediaResources/GameData/Audio/VOC_JP/JP_Test.ogg',
    ]);
    const scene = await files.get(episode.content!.sceneUrl!)!.json();
    const chapter = await files.get(episode.content!.url)!.json();
    expect(installed).toContain(scene.assets.backgrounds[1].url);

    expect(installed).toContain(scene.assets.music[242].url);
    expect(installed).toContain(scene.assets.sounds.SE_Test);
    expect(installed).toContain(chapter.nodes[0].voice);
  },
);

it('keeps a failed online transfer retryable instead of installing a blank scene', async () => {
  const recipe = catalog.getDynamicRecipe(episode.id)!;
  if (recipe.kind !== 'ba-live') throw Error('Expected live recipe');
  recipe.mediaCatalogUrl = root + '/MediaResources/Catalog/MediaCatalog.json';
  recipe.bundleCatalogUrl = undefined;
  recipe.cachedTables = {
    backgrounds: [{ Name: 1, BGFileName: 'UIs/BG_Test' }],
  };
  recipe.cachedSource!.content[0].BGName = 1;
  await expect(
    importDynamicBaChapter(
      episode,
      undefined,
      new AbortController().signal,
      () => {},
      {
        fetchImpl: async () =>
          Response.json({
            Table: {
              'uis/bg_test': {
                path: 'Prologue/UIs/BG_Test.jpg',
                Bytes: 1,
                Crc: 123,
              },
            },
          }),
        prepareCatalogAsset: async () => {
          throw Error('Transfer interrupted');
        },
      },
    ),
  ).rejects.toThrow('Transfer interrupted');
  expect(files.has(episode.content!.sceneUrl!)).toBe(false);
});

it('keeps a live chapter readable when a bundled sound cannot be decoded', async () => {
  const recipe = catalog.getDynamicRecipe(episode.id)!;
  if (recipe.kind !== 'ba-live') throw Error('Expected live recipe');
  recipe.cachedSource!.content[0].Sound = 'SE_Cartoon_02';
  const member =
    'prologgroup-assets-_mx-addressableasset-audio-sfx_scenarioeffect-_mxprolog-2025-07-02_assets_all_abcdef.bundle';
  const diagnostics = vi.spyOn(catalog, 'updateEpisodeDiagnostics');
  await importDynamicBaChapter(
    episode,
    [new File([zipSync({ [member]: Uint8Array.of(4) })], 'pack.zip')],
    new AbortController().signal,
    () => {},
  );
  expect(diagnostics).toHaveBeenCalledWith(
    episode.id,
    expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported-sound' }),
    ]),
  );
  const scene = await files.get(episode.content!.sceneUrl!)!.json();
  expect(scene.assets.sounds).toEqual({});
  expect(scene.steps[0].rows[0].TextJp).toBe('こんにちは');
});

it.each(['BGName', 'BGMId'])(
  'rejects unresolved online %s before preparing any media',
  async (field) => {
    const recipe = catalog.getDynamicRecipe(episode.id)!;
    if (recipe.kind !== 'ba-live') throw Error('Expected live recipe');
    recipe.cachedSource!.content[0][field] = 42;
    const prepareCatalogAsset = vi.fn();
    await expect(
      importDynamicBaChapter(
        episode,
        undefined,
        new AbortController().signal,
        () => {},
        { fetchImpl: async () => Response.json({}), prepareCatalogAsset },
      ),
    ).rejects.toThrow(/Missing Blue Archive (background|bgm): 42/);
    expect(prepareCatalogAsset).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  },
);

it('reuses only verified live outputs for the same origin, size and CRC', async () => {
  const recipe = catalog.getDynamicRecipe(episode.id)!;
  if (recipe.kind !== 'ba-live') throw Error('Expected live recipe');
  recipe.mediaCatalogUrl = root + '/media.json';
  recipe.bundleCatalogUrl = undefined;
  recipe.cachedTables = { backgrounds: [{ Name: 1, BGFileName: 'BG_Test' }] };
  recipe.cachedSource!.content[0].BGName = 1;
  const prepareCatalogAsset = vi.fn(async () => ({
    kind: 'bytes' as const,
    bytes: Uint8Array.of(42),
    verified: true as const,
    sha256: 'fixture',
  }));
  const install = (crc: number) =>
    importDynamicBaChapter(
      episode,
      undefined,
      new AbortController().signal,
      () => {},
      {
        fetchImpl: async () =>
          Response.json({
            Table: { bg: { path: 'Prologue/BG_Test.jpg', Bytes: 1, Crc: crc } },
          }),
        prepareCatalogAsset,
      },
    );
  await install(12);
  await install(12);
  expect(prepareCatalogAsset).toHaveBeenCalledTimes(1);
  await install(13);
  expect(prepareCatalogAsset).toHaveBeenCalledTimes(2);
  files.set(prefix + '/media/bg_1.jpg', new Response(Uint8Array.of(43)));
  await install(13);
  expect(prepareCatalogAsset).toHaveBeenCalledTimes(3);
});

it('uses the Nexon release manifest and extracts a verified raw Global model', async () => {
  const { globalSnapshotRoot, globalManifestUrl, parseGlobalCatalog } =
    await import('./ba/global-catalog');
  const recipe = catalog.getDynamicRecipe(episode.id);
  if (recipe?.kind !== 'ba-live') throw Error('Missing recipe');
  const glPrefix = '/private/ba-gl/' + group;
  const glEpisode = {
    ...episode,
    id: 'ba-gl-' + group,
    content: {
      ...episode.content!,
      url: glPrefix + '/chapter.json',
      sceneUrl: glPrefix + '/scene.json',
    },
  };
  vi.mocked(catalog.getDynamicRecipe).mockReturnValue({
    ...recipe,
    region: 'gl',
    episodeId: glEpisode.id,
    contentUrl: glEpisode.content.url,
    sceneUrl: glEpisode.content.sceneUrl,
    resourceBaseUrl: globalSnapshotRoot,
    mediaCatalogUrl:
      globalSnapshotRoot + '/MediaResources/Catalog/MediaCatalog.json',
    bundleCatalogUrl: globalSnapshotRoot + '/Android/bundleDownloadInfo.json',
  });
  const member = stem + 'dependency-2024-11-18_002_assets_all_1234567.bundle';
  const md5 = 'a'.repeat(32);
  const resource = (path: string) => ({
    resource_path: path,
    resource_hash: md5,
    resource_size: 1,
  });
  const manifest = {
    market_game_id: 'com.nexon.bluearchive',
    resources: [
      {
        resource_path: 'Preload/TableBundles/ExcelDB.db',
        resource_hash: '3f23ccd570961d35b6d99a4ea1b9f265',
        resource_size: 329715712,
      },
      resource('Preload/MediaResources/UIs/scene.jpg'),
      resource('GameData/Android/' + member),
      resource('Preload/MediaResources/../invalid.jpg'),
    ],
  };
  expect(() =>
    parseGlobalCatalog({ ...manifest, resources: manifest.resources.slice(1) }),
  ).toThrow('database');
  const [media] = parseGlobalCatalog(manifest);
  expect(media.map((e) => e.url)).toEqual([
    globalSnapshotRoot + '/MediaResources/UIs/scene.jpg',
  ]);
  const fetchImpl = vi.fn(async () => Response.json(manifest));
  const prepareCatalogAsset = vi.fn(async () => ({
    kind: 'bytes' as const,
    bytes: Uint8Array.of(3),
    sha256: 'test',
    verified: true as const,
  }));
  const installed = await importDynamicBaChapter(
    glEpisode,
    undefined,
    new AbortController().signal,
    () => {},
    { fetchImpl, prepareCatalogAsset },
  );
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
    globalManifestUrl,
    expect.anything(),
  );
  expect(prepareCatalogAsset).toHaveBeenCalledExactlyOnceWith({
    url: new URL('GameData/Android/' + member, globalManifestUrl).href,
    filename: member,
    bytes: 1,
    md5,
  });
  expect(installed).toContain(
    glPrefix + '/media/characters/arona_spr/arona_spr.skel',
  );
});

it('extracts a shared Spine background once and retains its authored animation and placement', async () => {
  const recipe = catalog.getDynamicRecipe(episode.id)!;
  if (recipe.kind !== 'ba-live') throw Error();
  recipe.cachedSource!.content = [
    {
      GroupId: group,
      SelectionGroup: 0,
      ScriptKr: '',
      TextJp: '空',
      BGName: 101,
    },
    {
      GroupId: group,
      SelectionGroup: 0,
      ScriptKr: '',
      TextJp: '空',
      BGName: 102,
    },
  ];
  recipe.cachedTables = {
    backgrounds: [101, 102].map((Name) => ({
      Name,
      BGFileName: 'UIs/03_Scenario/01_Background/SpineBG_Arona_spr',
      BGType: 'Spine',
      AnimationName: '01',
      SpineScale: 1.25,
      SpineLocalPosX: 80,
    })),
  };
  const member = 'assets-_mx-spinebackground-spinebg-_mxdependency-';
  const installed = await importDynamicBaChapter(
    episode,
    [
      new File([Uint8Array.of(1)], member + 'textassets-2025-01-01.bundle'),
      new File([Uint8Array.of(2)], member + 'textures-2025-01-01.bundle'),
    ],
    new AbortController().signal,
    () => {},
  );
  const scene = await files.get(episode.content!.sceneUrl!)!.json();
  const bg = scene.assets.backgrounds[101];
  expect(bg).toMatchObject({
    renderer: 'spine',
    animation: '01',
    scale: 1.25,
    x: 80,
  });
  expect(bg.pages).toHaveLength(2);
  expect(scene.assets.backgrounds[102].pages).toEqual(bg.pages);
  for (const file of [bg.skeleton, bg.atlas, ...bg.pages])
    expect(installed.filter((path) => path === file)).toHaveLength(1);
});
