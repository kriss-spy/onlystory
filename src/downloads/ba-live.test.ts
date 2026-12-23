import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkBaCatalogVersion,
  discoverAndImportBaLocalFolder,
  discoverBaStoriesFromDatabase,
  parseBaBundleCatalog,
  parseBaMediaCatalog,
  parseBaTableCatalog,
  planBaChapterAssets,
  syncBaLiveCatalog,
} from './ba-live';
import {
  getDynamicRecipe,
  getUserCatalogSnapshot,
  resetUserCatalogForTests,
} from './user-catalog';
import {
  catalogSyncSummary,
  runCatalogMetadataSync,
  resetCatalogSyncForTests,
} from './startup-sync';
import {
  DEFAULT_BA_ENDPOINTS,
  DEFAULT_BA_SCHEMAS,
  importCustomBaEndpoint,
  resetBaConfigForTests,
} from './ba-config';
import { loadEpisode } from '../content';
import { decodeBaChapter } from '../playback/ba/text';
import { run as runBaWorker } from './ba/worker.mjs';
import { loadSqlJs } from './ba/database.mjs';
import { scriptNameHash } from '../../scripts/ba-script-name.mjs';

function createStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

/**
 * Minimal FlatBuffer encoder matching scripts/ba-jp-schema-1.73.json field indexes
 * for ScenarioScriptExcel (GroupId:0, SelectionGroup:1, BGMId:2, Sound:3,
 * Transition:4, BGName:5, BGEffect:6, PopupFileName:7, ScriptKr:8, TextJp:9, VoiceId:14).
 */
function encodeScenarioRowFlatBuffer(fields: {
  groupId: number;
  scriptKr: string;
  textJp: string;
  bgName?: number;
  bgmId?: number;
}): Uint8Array {
  const enc = new TextEncoder();
  const krBytes = enc.encode(fields.scriptKr);
  const jpBytes = enc.encode(fields.textJp);
  const buf = new Uint8Array(512);
  const view = new DataView(buf.buffer);

  // Vtable at offset 4: 11 field slots (indices 0..10), total size = 4 + 11*2 = 26 bytes
  const vtOffset = 4;
  const vtSize = 4 + 11 * 2;
  const tableOffset = 32; // root table starts at 32 (4-byte aligned)
  view.setUint32(0, tableOffset, true);
  view.setUint16(vtOffset, vtSize, true);
  view.setUint16(vtOffset + 2, 48, true); // object size

  // Root table stores signed offset to vtable: tableOffset - vtOffset
  view.setInt32(tableOffset, tableOffset - vtOffset, true);

  // Field 0: GroupId (Int64 at +8)
  view.setUint16(vtOffset + 4 + 0 * 2, 8, true);
  view.setBigInt64(tableOffset + 8, BigInt(fields.groupId), true);

  // Field 2: BGMId (Int64 at +16)
  if (fields.bgmId) {
    view.setUint16(vtOffset + 4 + 2 * 2, 16, true);
    view.setBigInt64(tableOffset + 16, BigInt(fields.bgmId), true);
  }

  // Field 5: BGName (UInt32 at +24)
  if (fields.bgName) {
    view.setUint16(vtOffset + 4 + 5 * 2, 24, true);
    view.setUint32(tableOffset + 24, fields.bgName >>> 0, true);
  }

  // Field 8: ScriptKr (String uoffset at +28)
  let strCursor = tableOffset + 48;
  view.setUint16(vtOffset + 4 + 8 * 2, 28, true);
  view.setUint32(tableOffset + 28, strCursor - (tableOffset + 28), true);
  view.setUint32(strCursor, krBytes.length, true);
  buf.set(krBytes, strCursor + 4);
  strCursor += 4 + krBytes.length + 1;
  strCursor = (strCursor + 3) & ~3;

  // Field 9: TextJp (String uoffset at +32)
  view.setUint16(vtOffset + 4 + 9 * 2, 32, true);
  view.setUint32(tableOffset + 32, strCursor - (tableOffset + 32), true);
  view.setUint32(strCursor, jpBytes.length, true);
  buf.set(jpBytes, strCursor + 4);
  strCursor += 4 + jpBytes.length + 1;

  return buf.slice(0, strCursor);
}

async function createMinimalExcelDb(groupId: number): Promise<Uint8Array> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  try {
    db.exec(
      'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
    );
    db.exec('CREATE TABLE ScenarioCharacterNameDBSchema (Bytes BLOB);');
    const row1 = encodeScenarioRowFlatBuffer({
      groupId,
      scriptKr: '#title;New Live Chapter',
      textJp: '新しい物語の始まり',
    });
    const row2 = encodeScenarioRowFlatBuffer({
      groupId,
      scriptKr: '',
      textJp: 'ようこそ、先生！',
      bgName: 1001,
      bgmId: 50,
    });
    db.exec('BEGIN');
    const stmt = (db as any).prepare(
      'INSERT INTO ScenarioScriptDBSchema (GroupId, Bytes) VALUES (?, ?)',
    );
    stmt.run([groupId, row1]);
    stmt.run([groupId, row2]);
    stmt.free();
    db.exec('COMMIT');
    return (db as any).export() as Uint8Array;
  } finally {
    db.close();
  }
}

describe('Blue Archive Live Version Check, Discovery, Asset Planner & Local Import', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    resetBaConfigForTests();
    await resetUserCatalogForTests();
  });

  afterEach(async () => {
    resetBaConfigForTests();
    await resetUserCatalogForTests();
    vi.unstubAllGlobals();
  });

  it('retries JP discovery after server and table failures and commits only a verified desktop recovery', async () => {
    const db = await createMinimalExcelDb(990019);
    // Little-endian record with a UTF-16 file key and name.
    const word = (n: number) => [
      n & 255,
      (n >>> 8) & 255,
      (n >>> 16) & 255,
      n >>> 24,
    ];
    const name = [
      ...word(10),
      ...Array.from('ExcelDB.db').flatMap((c) => [c.charCodeAt(0), 0]),
    ];
    const bytes = Uint8Array.from([
      2,
      ...word(1),
      ...name,
      8,
      ...name,
      ...word(db.length),
      ...word(0),
      ...word(42),
      ...word(0),
      ...word(0),
      ...word(-1),
    ]);
    const base = DEFAULT_BA_ENDPOINTS.jp.resourceBaseUrl + '/TableBundles/';
    const liveRoot = 'https://prod-clientpatch.bluearchiveyostar.com/r98_live';
    let published = false;
    let blocked = true;
    const json = (body: unknown) => ({
      bytes: new TextEncoder().encode(JSON.stringify(body)),
      status: 200,
      contentType: 'application/json',
    });
    const desktopFetch = vi.fn(async (url: string) => {
      if (url.includes('prod-noticeindex'))
        return json({ LatestAndroidClientVersion: '1.75.477510' });
      if (url === DEFAULT_BA_ENDPOINTS.jp.serverInfoUrl) {
        if (!published)
          throw Error(
            "Error invoking remote method 'onlystory:fetch-allowlisted': Error: Upstream source returned HTTP 403",
          );
        return json({
          ConnectionGroups: [
            {
              Name: 'Prod-Audit',
              IsLivePublished: true,
              OverrideConnectionGroups: [
                { Name: '1.75', AddressablesCatalogUrlRoot: liveRoot },
                {
                  Name: '1.0',
                  AddressablesCatalogUrlRoot:
                    'https://prod-clientpatch.bluearchiveyostar.com/old',
                },
              ],
            },
          ],
        });
      }
      if (url.startsWith(liveRoot) && (blocked || url.endsWith('.json')))
        throw Error('HTTP 404');
      if (
        url !== base + 'TableCatalog.bytes' &&
        url !== liveRoot + '/TableBundles/TableCatalog.bytes'
      )
        throw Error('Unexpected URL: ' + url);
      return { bytes, status: 200, contentType: 'application/octet-stream' };
    });
    const readCatalogAsset = vi.fn(async () => new Uint8Array(db));
    const first = await syncBaLiveCatalog({ desktopFetch, readCatalogAsset });
    expect(first.version).toBe(
      'JP snapshot ' + DEFAULT_BA_SCHEMAS.jp.gameVersion,
    );
    expect(first.discoveredEpisodes).toBe(1);
    expect(readCatalogAsset).toHaveBeenCalledWith({
      url: base + 'ExcelDB.db',
      bytes: db.length,
      crc: '42',
      filename: 'ExcelDB.db',
      sha256: DEFAULT_BA_SCHEMAS.jp.databaseSha256,
    });
    const retry = await syncBaLiveCatalog({ desktopFetch, readCatalogAsset });
    expect(retry.skipped).toBe(true);
    expect(readCatalogAsset).toHaveBeenCalledTimes(1);
    expect(desktopFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json',
      DEFAULT_BA_ENDPOINTS.jp.serverInfoUrl,
      base + 'TableCatalog.bytes',
      'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json',
      DEFAULT_BA_ENDPOINTS.jp.serverInfoUrl,
    ]);

    published = true;
    resetCatalogSyncForTests();
    const sync = () =>
      runCatalogMetadataSync({
        games: ['ba'],
        isOnline: () => true,
        isDesktop: () => true,
        desktopFetch,
        readCatalogAsset,
      });
    const denied = await sync();
    expect(denied.games.ba).toMatchObject({
      status: 'snapshot',
      unavailableCatalog: 'JP 1.75',
    });
    expect(catalogSyncSummary(denied, (key) => key)).toContain(
      'catalog unavailable',
    );
    expect(readCatalogAsset).toHaveBeenCalledTimes(1);
    blocked = false;
    readCatalogAsset.mockRejectedValueOnce(Error('Catalog checksum mismatch'));
    expect((await sync()).games.ba.status).toBe('error');
    expect(getUserCatalogSnapshot().syncState.ba?.version).toBe(first.version);
    const live = await createMinimalExcelDb(990020);
    readCatalogAsset.mockResolvedValueOnce(new Uint8Array(live));
    const recovered = await sync();
    expect(recovered.games.ba).toMatchObject({
      status: 'updated',
      version: 'JP 1.75',
      addedEpisodes: 1,
    });
    expect(recovered.games.ba.unavailableCatalog).toBeUndefined();
    expect(readCatalogAsset).toHaveBeenLastCalledWith({
      url: liveRoot + '/TableBundles/ExcelDB.db',
      bytes: live.length,
      crc: '42',
      filename: 'ExcelDB.db',
      sha256: undefined,
    });
    expect(getUserCatalogSnapshot().syncState.ba?.resourceBaseUrl).toBe(
      liveRoot,
    );
    expect(getDynamicRecipe('ba-jp-990020')?.kind).toBe('ba-live');
    expect((await sync()).games.ba.status).toBe('up-to-date');
    expect(readCatalogAsset).toHaveBeenCalledTimes(3);
    resetCatalogSyncForTests();
  });

  it('does not hide failures for custom endpoints, cancelled requests or unrelated JP errors', async () => {
    const desktopFetch = vi.fn(async () => {
      throw Error('Upstream source returned HTTP 500');
    });
    await expect(checkBaCatalogVersion({ desktopFetch })).rejects.toThrow(
      'HTTP 500',
    );
    desktopFetch.mockRejectedValueOnce(
      new DOMException('Cancelled', 'AbortError'),
    );
    await expect(
      checkBaCatalogVersion({ region: 'gl', desktopFetch }),
    ).rejects.toThrow('Cancelled');
    importCustomBaEndpoint({
      ...DEFAULT_BA_ENDPOINTS.jp,
      label: 'User configuration',
    });
    desktopFetch.mockRejectedValueOnce(
      Error('Upstream source returned HTTP 403'),
    );
    await expect(checkBaCatalogVersion({ desktopFetch })).rejects.toThrow(
      'HTTP 403',
    );
  });

  it('uses the pinned Global database when the bundled server-info URL is unavailable and preserves state on failed verification', async () => {
    const desktopFetch = vi.fn(async () => {
      throw Error('Upstream source returned HTTP 404');
    });
    const readCatalogAsset = vi.fn(async () => {
      throw Error('Catalog checksum mismatch');
    });
    await expect(
      syncBaLiveCatalog({ region: 'gl', desktopFetch, readCatalogAsset }),
    ).rejects.toThrow('Catalog checksum mismatch');
    expect(readCatalogAsset).toHaveBeenCalledWith(
      expect.objectContaining({ sha256: DEFAULT_BA_SCHEMAS.gl.databaseSha256 }),
    );
    expect(desktopFetch).toHaveBeenCalledTimes(1);
    expect(getUserCatalogSnapshot().syncState.ba).toBeUndefined();
  });

  it('checks BA catalog version and skips re-downloading ExcelDB.db when unchanged', async () => {
    const dbBytes = await createMinimalExcelDb(990001);
    const serverInfo = {
      ConnectionGroups: [
        {
          OverrideConnectionGroups: [
            {
              Name: 'r99_live_build',
              AddressablesCatalogUrlRoot:
                'https://prod-clientpatch.bluearchiveyostar.com/r99_live_build',
            },
          ],
        },
      ],
    };
    const tableCatalog = {
      Table: {
        'ExcelDB.db': {
          Name: 'ExcelDB.db',
          Size: dbBytes.byteLength,
          Crc: 123456,
        },
      },
    };

    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('yostar-serverinfo')) {
        return new Response(JSON.stringify(serverInfo));
      }
      if (url.includes('TableCatalog.json')) {
        return new Response(JSON.stringify(tableCatalog));
      }
      return new Response('not found', { status: 404 });
    });
    const mockReadAsset = vi.fn(
      async () => new Uint8Array(dbBytes) as Uint8Array<ArrayBuffer>,
    );

    // First version check reports not up to date
    const check1 = await checkBaCatalogVersion({
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(check1.upToDate).toBe(false);
    expect(check1.latestVersion).toBe('r99_live_build');

    // First live sync downloads ExcelDB.db and discovers story 990001
    const sync1 = await syncBaLiveCatalog({
      fetchImpl: mockFetch as unknown as typeof fetch,
      readCatalogAsset: mockReadAsset,
    });
    expect(sync1.skipped).toBe(false);
    expect(sync1.discoveredEpisodes).toBe(1);
    expect(mockReadAsset).toHaveBeenCalledTimes(1);
    expect(
      getUserCatalogSnapshot().episodes.some((e) => e.id === 'ba-jp-990001'),
    ).toBe(true);
    expect(getDynamicRecipe('ba-jp-990001')?.kind).toBe('ba-live');

    // Second live sync detects version match and skips downloading ExcelDB.db!
    const sync2 = await syncBaLiveCatalog({
      fetchImpl: mockFetch as unknown as typeof fetch,
      readCatalogAsset: mockReadAsset,
    });
    expect(sync2.skipped).toBe(true);
    expect(sync2.upToDate).toBe(true);
    expect(mockReadAsset).toHaveBeenCalledTimes(1);
  });

  it('syncs through a library server after manual initiation and checks only the version on subsequent startup', async () => {
    const database = await createMinimalExcelDb(990005);
    const root = 'https://prod-clientpatch.bluearchiveyostar.com/r123';
    const requests: string[] = [];
    let blocked = true;
    const pinned = DEFAULT_BA_ENDPOINTS.jp.resourceBaseUrl!;
    const snapshotDb = await createMinimalExcelDb(990006);
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', async (input: string, options: RequestInit) => {
      const url = new URL(input, 'http://localhost');
      expect(url.origin).toBe('http://localhost');
      requests.push(url.pathname);
      if (url.pathname === '/api/ba/capabilities.json')
        return Response.json({ blueArchiveSync: true });
      expect(new Headers(options.headers).get('X-Onlystory-Sync')).toBe('1');
      const target = url.searchParams.get('url');
      if (target?.includes('yostar-serverinfo')) {
        if (url.searchParams.get('custom') === '1')
          return Response.json({ error: 'HTTP 403' }, { status: 502 });
        return Response.json({ resourceBaseUrl: root, version: 'new-JP' });
      }
      if (target === root + '/TableBundles/TableCatalog.json' && blocked)
        return Response.json({ error: 'HTTP 403' }, { status: 502 });
      if (target === pinned + '/TableBundles/TableCatalog.json')
        return Response.json({
          Table: { 'ExcelDB.db': { Size: snapshotDb.length, Crc: 41 } },
        });
      if (target === pinned + '/TableBundles/ExcelDB.db')
        return new Response(new Uint8Array(snapshotDb));
      if (target === root + '/TableBundles/TableCatalog.json')
        return Response.json({
          Table: { 'ExcelDB.db': { Size: database.length, Crc: 42 } },
        });
      if (
        target === root + '/TableBundles/ExcelDB.db' &&
        url.searchParams.get('crc') === '42'
      )
        return new Response(new Uint8Array(database));
      return new Response('Missing', { status: 404 });
    });
    resetCatalogSyncForTests();
    try {
      const options = { games: ['ba'] as ['ba'], isOnline: () => true };
      const first = await runCatalogMetadataSync({
        ...options,
        trigger: 'startup',
      });
      expect(first.games.ba.status).toBe('skipped');
      expect(requests).toEqual([]);
      const fallback = await runCatalogMetadataSync(options);
      expect(fallback.games.ba.status).toBe('snapshot');
      expect(getDynamicRecipe('ba-jp-990006')?.kind).toBe('ba-live');
      blocked = false;
      requests.length = 0;
      const manual = await runCatalogMetadataSync(options);
      expect(manual.games.ba.status).toBe('updated');
      expect(manual.games.ba.version).toBe('new-JP');
      expect(manual.games.ba.unavailableCatalog).toBeUndefined();
      expect(getDynamicRecipe('ba-jp-990005')?.kind).toBe('ba-live');
      expect(requests).toEqual([
        '/api/ba/capabilities.json',
        '/api/ba/catalog',
        '/api/ba/catalog',
        '/api/ba/database',
      ]);
      requests.length = 0;
      const again = await runCatalogMetadataSync({
        ...options,
        trigger: 'startup',
      });
      expect(again.games.ba.skippedUnchanged).toBe(true);
      expect(requests).toEqual([
        '/api/ba/capabilities.json',
        '/api/ba/catalog',
      ]);
      importCustomBaEndpoint({ ...DEFAULT_BA_ENDPOINTS.jp, label: 'Custom' });
      expect((await runCatalogMetadataSync(options)).games.ba.status).toBe(
        'error',
      );
      expect(getUserCatalogSnapshot().syncState.ba?.version).toBe('new-JP');
    } finally {
      resetCatalogSyncForTests();
    }
  });

  it('discovers stories from ExcelDB.db via local folder import without network requests', async () => {
    const dbBytes = await createMinimalExcelDb(990002);
    const dbFile = {
      name: 'ExcelDB.db',
      size: dbBytes.byteLength,
      arrayBuffer: async () =>
        dbBytes.buffer.slice(
          dbBytes.byteOffset,
          dbBytes.byteOffset + dbBytes.byteLength,
        ),
    } as unknown as File;

    // Ensure fetch is never called during local folder import
    const fetchSpy = vi.fn(() => {
      throw new Error('Network should not be used for local folder import');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const result = await discoverAndImportBaLocalFolder([dbFile], {
      region: 'jp',
      importImmediately: false,
    });
    expect(result.discoveredEpisodes).toBe(1);
    expect(result.episodes[0].id).toBe('ba-jp-990002');
    expect(result.episodes[0].title).toBe('新しい物語の始まり');
    expect(result.episodes[0].dynamicSource?.kind).toBe('ba-local');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Running discovery directly respects existingIds deduplication
    const again = await discoverBaStoriesFromDatabase(dbBytes, {
      existingIds: new Set(['ba-jp-990002']),
    });
    expect(again.episodes).toHaveLength(0);
    expect(again.totalGroupsInDb).toBe(1);
  });

  it('opens compiled live JP and Global chapters with command-only openings and independent cache keys', async () => {
    const group = 990081;
    const db = await createMinimalExcelDb(group);
    const cache = new Map<string, Response>();
    vi.stubGlobal('window', { caches: {} });
    vi.stubGlobal('caches', {
      open: async () => ({
        put: async (key: string, value: Response) => cache.set(key, value),
        match: async (key: string) => cache.get(key)?.clone(),
      }),
    });
    const urls = new Set<string>();
    for (const region of ['jp', 'gl'] as const) {
      const { episodes, recipes } = await discoverBaStoriesFromDatabase(db, {
        region,
      });
      const episode = episodes[0];
      const source = recipes[episode.id].cachedSource!;
      source.content.unshift({
        ...source.content[0],
        ScriptKr: '',
        TextJp: '',
      });
      const names = recipes[episode.id].cachedCharacters!;
      const { assets } = planBaChapterAssets({
        region,
        group,
        rows: source.content,
        characters: names.DataList,
        mediaCatalog: [],
        bundleCatalog: [],
      });
      const result = await runBaWorker({
        recipe: {
          version: 2,
          group,
          tolerant: true,
          episode,
          inputs: [],
          outputs: [],
          assets,
          inlineSource: { source, names },
        },
        files: [],
      });
      for (const url of result.installationFiles) {
        expect(urls.has(url)).toBe(false);
        urls.add(url);
      }
      const chapter = await cache.get(episode.content!.url)!.clone().json();
      const loaded = await loadEpisode(episode, true);
      expect(episode.entryNodeId).toBe(group + ':0');
      expect(loaded.entryNodeId).toBe(group + ':1');
      expect(loaded.content!.count).toBe(episode.content!.count + 1);
      expect(loaded.renderer!.payload).toMatchObject({ id: episode.id });
      expect(() =>
        decodeBaChapter(chapter, { ...episode, acquisition: undefined }),
      ).toThrow('library version');
      expect(() =>
        decodeBaChapter({ ...chapter, entryNodeId: group + ':0' }, episode),
      ).toThrow('entry');
      expect(() =>
        decodeBaChapter({ ...chapter, id: 'ba-jp-1234' }, episode),
      ).toThrow('library version');
    }
  });

  it('plans on-demand BA assets from MediaCatalog and bundleDownloadInfo by Unity asset path/name', () => {
    const base = 'https://prod-clientpatch.bluearchiveyostar.com/r99';
    const mediaCatalog = parseBaMediaCatalog(
      {
        Table: {
          bg1: {
            Path: 'GameData/UIs/03_Scenario/01_Background/BG_Campus.jpg',
            FileName: 'BG_Campus.jpg',
            Bytes: 50000,
            Crc: 1111,
          },
          bgm1: {
            Path: 'GameData/Audio/BGM/Theme_01.ogg',
            FileName: 'Theme_01.ogg',
            Bytes: 80000,
            Crc: 2222,
          },
          sfx1: {
            Path: 'GameData/Audio/SFX/SE_Door.ogg',
            FileName: 'SE_Door.ogg',
            Bytes: 12000,
            Crc: 3333,
          },
          voice1: {
            Path: 'GameData/Audio/VOC_JP/JP_990001_01.ogg',
            FileName: 'JP_990001_01.ogg',
            Bytes: 24000,
            Crc: 4444,
          },
        },
      },
      base,
    );
    const bundleCatalog = parseBaBundleCatalog(
      {
        BundleFiles: [
          {
            Name: 'spinecharacters-arona_spr-_mxload-textassets.bundle',
            Size: 150000,
            Crc: 5555,
          },
        ],
      },
      base,
    );
    const tableCatalog = parseBaTableCatalog(
      {
        Table: {
          'ExcelDB.db': { Name: 'ExcelDB.db', Size: 9999, Crc: 7777 },
        },
      },
      base,
    );
    expect(tableCatalog).toHaveLength(1);

    const plan = planBaChapterAssets({
      group: 990001,
      rows: [
        {
          BGName: 1001,
          BGMId: 50,
          Sound: 'SE_Door',
          VoiceJp: 'JP_990001_01',
          Transition: 7,
          ScriptKr: '1;아로나;01;Hello\n2;없는캐릭터;01;Missing',
        },
      ],
      characters: [
        {
          CharacterName: scriptNameHash('아로나'),
          NameKR: '아로나',
          NameJP: 'アロナ',
          SpinePrefabName: 'CharacterSpine_arona',
        },
      ],
      tables: {
        backgrounds: [
          { Name: 1001, BGFileName: 'UIs/03_Scenario/01_Background/BG_Campus' },
        ],
        bgm: [
          {
            Id: 50,
            Path: 'Audio/BGM/Theme_01',
            LoopStartTime: 1,
            LoopEndTime: 60,
          },
        ],
        transitions: [
          {
            Name: 7,
            TransitionIn: 'fade',
            TransitionOut: 'fade',
            TransitionInDuration: 500,
            TransitionOutDuration: 500,
          },
        ],
      },
      mediaCatalog,
      bundleCatalog,
    });

    expect(plan.inputs.map((i) => i.role)).toEqual([
      'background',
      'bgm',
      'sound',
      'voice',
      'character-bundle',
    ]);
    expect(plan.models).toEqual([
      { model: 'arona_spr', actors: ['아로나'], parts: [{ input: 4 }] },
    ]);
    expect(plan.assets.characters['없는캐릭터']).toMatchObject({
      invisible: true,
    });
    expect(plan.assets.backgrounds['1001']?.url).toBe(
      '/private/ba-live/990001/media/bg_1001.jpg',
    );
    expect(plan.assets.music['50']?.url).toBe(
      '/private/ba-live/990001/media/bgm_50.ogg',
    );
    expect(plan.assets.sounds['SE_Door']).toBe(
      '/private/ba-live/990001/media/sfx_SE_Door.ogg',
    );
    expect(plan.assets.voices['JP_990001_01']).toBe(
      '/private/ba-live/990001/media/voice_JP_990001_01.ogg',
    );
    expect(plan.assets.transitions['7']?.TransitionIn).toBe('fade');
    expect(plan.missing).toContainEqual({
      kind: 'character',
      reference: '없는캐릭터',
    });
  });
});
