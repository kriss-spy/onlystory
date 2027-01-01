import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkBaCatalogVersion,
  importDynamicBaChapter,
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
  removeUserEpisodes,
  resetUserCatalogForTests,
  upsertUserCatalog,
} from './user-catalog';
import {
  catalogSyncSummary,
  runCatalogMetadataSync,
  resetCatalogSyncForTests,
} from './startup-sync';
import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import {
  DEFAULT_BA_ENDPOINTS,
  DEFAULT_BA_SCHEMAS,
  BUNDLED_BA_DATABASE_KEYS,
  importCustomBaEndpoint,
  resetBaConfigForTests,
} from './ba-config';
import { glRoot, jpRelease } from './ba/catalog-metadata.mjs';
import { loadEpisode } from '../content';
import { decodeBaChapter } from '../playback/ba/text';
import cnSnapshot from '../../desktop/cn-snapshot.json';
import { japanEnglishSource } from './ba/live-english';
import { downloadBaInputs } from './ba/transfers';
import { verifyBaReader } from './ba/completeness';
import { initialBaState, applyBaRow } from '../playback/ba/state';
import type { BaRow } from '../playback/ba/types';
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
  textEn?: string;
  bgName?: number;
  bgmId?: number;
}): Uint8Array {
  const enc = new TextEncoder();
  const krBytes = enc.encode(fields.scriptKr);
  const jpBytes = enc.encode(fields.textJp);
  const buf = new Uint8Array(512);
  const view = new DataView(buf.buffer);

  // Vtable at offset 4: 13 field slots through Global TextEn at index 12
  const vtOffset = 4;
  const vtSize = 4 + 13 * 2;
  const tableOffset = 40;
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

  if (fields.textEn) {
    const en = enc.encode(fields.textEn);
    strCursor = (strCursor + 3) & ~3;
    view.setUint16(vtOffset + 4 + 12 * 2, 36, true);
    view.setUint32(tableOffset + 36, strCursor - (tableOffset + 36), true);
    view.setUint32(strCursor, en.length, true);
    buf.set(en, strCursor + 4);
    strCursor += 4 + en.length + 1;
  }
  return buf.slice(0, strCursor);
}

async function createMinimalExcelDb(
  groupId: number,
  english = false,
): Promise<Uint8Array> {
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
      textEn: english ? 'New chapter' : undefined,
    });
    const row2 = encodeScenarioRowFlatBuffer({
      groupId,
      scriptKr: '#na;Welcome',
      textJp: 'ようこそ、先生！',
      textEn: english ? 'Welcome,[wa:300] [USERNAME]!' : undefined,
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
    const translated = await createMinimalExcelDb(990019, true);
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
        return json({ LatestAndroidClientVersion: `${jpRelease}.484297` });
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
                { Name: jpRelease, AddressablesCatalogUrlRoot: liveRoot },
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
    const originals = vi.fn(
      async ({ url }: { url: string }) =>
        new Uint8Array(url.startsWith(glRoot) ? translated : db),
    );
    const readCatalogAsset = async (spec: { url: string }) => {
      if (spec.url === cnSnapshot.url) throw Error('Mainland CDN unavailable');
      return originals(spec);
    };
    const first = await syncBaLiveCatalog({ desktopFetch, readCatalogAsset });
    expect(first.version).toBe(
      'JP snapshot ' + DEFAULT_BA_SCHEMAS.jp.gameVersion,
    );
    expect(first.discoveredEpisodes).toBe(1);
    expect(originals).toHaveBeenCalledWith({
      url: base + 'ExcelDB.db',
      bytes: db.length,
      crc: '42',
      filename: 'ExcelDB.db',
      sha256: DEFAULT_BA_SCHEMAS.jp.databaseSha256,
    });
    expect(getUserCatalogSnapshot().episodes).toMatchObject([
      { id: 'ba-jp-990019', textLocales: ['ja', 'en'] },
    ]);
    expect(getDynamicRecipe('ba-jp-990019')).toMatchObject({
      region: 'jp',
      resourceBaseUrl: DEFAULT_BA_ENDPOINTS.jp.resourceBaseUrl,
      cachedSource: {
        englishText: ['New chapter', 'Welcome,[wa:300] [USERNAME]!'],
      },
    });
    expect(getDynamicRecipe('ba-gl-990019')).toBeUndefined();
    const retry = await syncBaLiveCatalog({ desktopFetch, readCatalogAsset });
    expect(retry.skipped).toBe(true);
    expect(originals).toHaveBeenCalledTimes(2);
    expect(desktopFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json',
      DEFAULT_BA_ENDPOINTS.jp.serverInfoUrl,
      base + 'TableCatalog.bytes',
      DEFAULT_BA_ENDPOINTS.gl.serverInfoUrl,
      'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json',
      DEFAULT_BA_ENDPOINTS.jp.serverInfoUrl,
    ]);

    published = true;
    resetCatalogSyncForTests();
    const sync = () =>
      runCatalogMetadataSync({
        trigger: 'startup',
        games: ['ba'],
        isOnline: () => true,
        isDesktop: () => true,
        desktopFetch,
        readCatalogAsset,
      });
    const denied = await sync();
    expect(denied.games.ba).toMatchObject({
      status: 'snapshot',
      unavailableCatalog: `JP ${jpRelease}`,
    });
    expect(catalogSyncSummary(denied, (key) => key)).toContain(
      'catalog unavailable',
    );
    expect(originals).toHaveBeenCalledTimes(2);
    blocked = false;
    originals.mockRejectedValueOnce(Error('Catalog checksum mismatch'));
    expect((await sync()).games.ba.status).toBe('error');
    expect(getUserCatalogSnapshot().syncState.ba?.version).toBe(first.version);
    const live = await createMinimalExcelDb(990020);
    originals.mockResolvedValueOnce(new Uint8Array(live));
    const recovered = await sync();
    expect(recovered.games.ba).toMatchObject({
      status: 'updated',
      version: `JP ${jpRelease}`,
      addedEpisodes: 1,
    });
    expect(recovered.games.ba.unavailableCatalog).toBeUndefined();
    expect(originals).toHaveBeenNthCalledWith(4, {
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
    expect(originals).toHaveBeenCalledTimes(5);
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
    importCustomBaEndpoint(DEFAULT_BA_ENDPOINTS.gl);
    await expect(
      checkBaCatalogVersion({ region: 'gl', desktopFetch }),
    ).rejects.toThrow('HTTP 500');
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

  it('bounds a stalled Global version check independently of the verified database and reports a snapshot', async () => {
    const db = await createMinimalExcelDb(990021, true);
    const desktopFetch = vi.fn(() => new Promise<never>(() => {}));
    const readCatalogAsset = vi.fn(async () => new Uint8Array(db));
    vi.stubGlobal('window', {
      onlystoryDesktop: {
        platform: 'android',
        fetchAllowlisted: desktopFetch,
        readCatalogAsset,
      },
    });
    resetCatalogSyncForTests();
    vi.useFakeTimers();
    try {
      const sync = runCatalogMetadataSync({
        games: ['ba'],
        baRegion: 'gl',
        isOnline: () => true,
      });
      expect(desktopFetch).toHaveBeenCalledWith(
        DEFAULT_BA_ENDPOINTS.gl.serverInfoUrl,
        expect.anything(),
      );
      expect(readCatalogAsset).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      expect(readCatalogAsset).toHaveBeenCalledWith({
        url: glRoot + '/TableBundles/ExcelDB.db',
        bytes: 329715712,
        crc: '3999106032',
        sha256: DEFAULT_BA_SCHEMAS.gl.databaseSha256,
        filename: 'ExcelDB.db',
      });
      const result = await sync;
      expect(result.games.ba).toMatchObject({
        status: 'snapshot',
        version: 'Global snapshot ' + DEFAULT_BA_SCHEMAS.gl.gameVersion,
        addedEpisodes: 1,
      });
      expect(getDynamicRecipe('ba-gl-990021')).toMatchObject({
        region: 'gl',
        resourceBaseUrl: glRoot,
        mediaCatalogUrl: glRoot + '/MediaResources/Catalog/MediaCatalog.json',
      });
      expect(desktopFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      resetCatalogSyncForTests();
    }
  });

  it('cancels a stalled Global check without starting a snapshot download', async () => {
    const controller = new AbortController();
    const readCatalogAsset = vi.fn();
    const sync = syncBaLiveCatalog({
      region: 'gl',
      desktopFetch: () => new Promise<never>(() => {}),
      readCatalogAsset,
      signal: controller.signal,
    });
    controller.abort();
    await expect(sync).rejects.toMatchObject({ name: 'AbortError' });
    expect(readCatalogAsset).not.toHaveBeenCalled();
  });

  it('skips unchanged JP data at startup and restores removed stories on manual sync', async () => {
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
      async (_spec: { url: string }) =>
        new Uint8Array(dbBytes) as Uint8Array<ArrayBuffer>,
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
    expect(mockReadAsset).toHaveBeenCalledTimes(2);
    expect(mockReadAsset.mock.calls[1][0].url).toBe(cnSnapshot.url);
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
    // Wrong CN bytes were refused. Only that supplemental file is retried.
    expect(mockReadAsset).toHaveBeenCalledTimes(3);
    expect(mockReadAsset.mock.calls[2][0].url).toBe(cnSnapshot.url);
    expect(getDynamicRecipe('ba-jp-990001')).not.toHaveProperty(
      'chineseChecked',
    );

    await removeUserEpisodes(['ba-jp-990001'], { cleanupCache: false });
    const options = {
      games: ['ba'] as ['ba'],
      isDesktop: () => true,
      isOnline: () => true,
      fetchImpl: mockFetch as unknown as typeof fetch,
      readCatalogAsset: mockReadAsset,
    };
    const startup = await runCatalogMetadataSync({
      ...options,
      trigger: 'startup',
    });
    expect(startup.games.ba.skippedUnchanged).toBe(true);
    expect(getDynamicRecipe('ba-jp-990001')).toBeUndefined();
    const manual = await runCatalogMetadataSync({
      ...options,
      trigger: 'manual',
    });
    expect(manual.games.ba.addedEpisodes).toBe(1);
    expect(getDynamicRecipe('ba-jp-990001')?.kind).toBe('ba-live');
    resetCatalogSyncForTests();
  });

  it('uses desktop native extractBaCatalog fast-path without transferring ExcelDB.db bytes to the renderer', async () => {
    const serverInfo = {
      ConnectionGroups: [
        {
          OverrideConnectionGroups: [
            {
              Name: 'r101_native_build',
              AddressablesCatalogUrlRoot:
                'https://prod-clientpatch.bluearchiveyostar.com/r101_native_build',
            },
          ],
        },
      ],
    };
    const tableCatalog = {
      Table: {
        'ExcelDB.db': {
          Name: 'ExcelDB.db',
          Size: 220_000_000,
          Crc: 987654,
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
    const mockReadAsset = vi.fn(async () => {
      throw new Error('readCatalogAsset must not be called on native path');
    });
    const mockExtract = vi.fn(async (req) => {
      if (req.region === 'cn') {
        return {
          groupRows: [
            [
              990502,
              [{ GroupId: 990502, SelectionGroup: 0, ScriptKr: '#title;标题' }],
            ],
            [
              990503,
              [{ GroupId: 990503, SelectionGroup: 0, ScriptKr: '#na;后续' }],
            ],
          ] as [number, Record<string, any>[]][],
          allGroupIds: [990502, 990503],
          characters: [],
          localizeEntries: [],
          modes: [],
          eventSeasons: [],
          eventScenarios: [],
          backgrounds: [],
          bgm: [],
          transitions: [],
          totalGroupsInDb: 2,
        };
      }
      expect(req.region).toBe('jp');
      expect(req.allowRemoteKey).toBe(true);
      expect(req.allowShiftProbe).toBe(true);
      expect(req.spec.bytes).toBe(220_000_000);
      expect(req.spec.crc).toBe('987654');
      expect(Array.isArray(req.existingGroups)).toBe(true);
      return {
        groupRows: [
          [
            990502,
            [
              {
                GroupId: 990502,
                SelectionGroup: 0,
                ScriptKr: '#title;Native Ep 2',
                TextJp: 'ネイティブ抽出テスト',
              },
            ],
          ],
          [
            990503,
            [
              {
                GroupId: 990503,
                SelectionGroup: 0,
                ScriptKr: '#wait;1000\n#na;More',
                TextJp: '続き',
              },
            ],
          ],
        ] as [number, Record<string, any>[]][],
        // Includes an existing episode (990501) so event ordering stays at 2!
        allGroupIds: [990501, 990502, 990503],
        characters: [{ NameKR: '아로나', NameJP: 'アロナ' }],
        localizeEntries: [
          [scriptNameHash('Event_Name_900'), 'テストイベント'],
        ] as [number, string][],
        modes: [],
        eventSeasons: [{ EventContentId: 900, Name: 'Event_Name_900' }],
        eventScenarios: [
          { Id: 1, EventContentId: 900, ScenarioGroupId: [990501, 990502] },
          { Id: 2, EventContentId: 900, ScenarioGroupId: [990503] },
        ],
        eventPairs: [[990502, 990503]] as [number, number][],
        videos: [{ Id: 44, VideoPath: ['Scenario/Main/Chapter44'] }],
        backgrounds: [],
        bgm: [],
        transitions: [],
        totalGroupsInDb: 3,
      };
    });

    const synced = await syncBaLiveCatalog({
      fetchImpl: mockFetch as unknown as typeof fetch,
      readCatalogAsset: mockReadAsset,
      extractBaCatalog: mockExtract,
    });
    expect(synced.skipped).toBe(false);
    expect(synced.discoveredEpisodes).toBe(1);
    expect(mockExtract).toHaveBeenCalledTimes(2);
    expect(mockExtract.mock.calls[1][0]).toMatchObject({
      region: 'cn',
      allowRemoteKey: false,
      keyCandidates: [],
      spec: { url: cnSnapshot.url, sha256: cnSnapshot.sha256 },
    });
    expect(mockReadAsset).not.toHaveBeenCalled();

    const ep = getUserCatalogSnapshot().episodes.find(
      (e) => e.id === 'ba-jp-990502',
    );
    expect(ep).toBeDefined();
    expect(ep?.textLocales).toEqual(['ja', 'zh-CN']);
    expect(getDynamicRecipe('ba-jp-990502')).toMatchObject({
      cachedSource: { chinese: { text: ['标题', '后续'] } },
    });
    expect(ep?.story).toBe('テストイベント');
    expect(ep?.title).toBe('ネイティブ抽出テスト');
    expect(ep?.order).toBe(2);
    expect(ep?.content?.continuation).toEqual({ group: 990503, offset: 1 });
    expect(getDynamicRecipe('ba-jp-990502')).toMatchObject({
      kind: 'ba-live',
      cachedTables: {
        videos: [{ Id: 44, VideoPath: ['Scenario/Main/Chapter44'] }],
      },
    });

    // A subsequent sync forwards already-discovered group IDs in existingGroups so
    // the main process skips decoding and transferring known chapters.
    mockExtract.mockClear();
    await syncBaLiveCatalog({
      force: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
      extractBaCatalog: mockExtract,
    });
    expect(mockExtract).toHaveBeenCalledTimes(1);
    expect(mockExtract.mock.calls[0][0].existingGroups).toEqual(
      expect.arrayContaining([990502, 990503]),
    );

    // Verify key-rotation error message matches the JS fallback path.
    mockExtract.mockRejectedValueOnce(
      new Error('BA database authentication failed at page 1'),
    );
    await expect(
      syncBaLiveCatalog({
        force: true,
        fetchImpl: mockFetch as unknown as typeof fetch,
        extractBaCatalog: mockExtract,
      }),
    ).rejects.toThrow(
      /Blue Archive updated its database encryption key for r101_native_build/,
    );
  });

  it('retries missing English and checks each region independently on library-server startup', async () => {
    const database = await createMinimalExcelDb(990005);
    let translated = await createMinimalExcelDb(990005, true);
    let globalVersion = '';
    const root = 'https://prod-clientpatch.bluearchiveyostar.com/r123';
    const requests: string[] = [];
    let blocked = true;
    const pinned = DEFAULT_BA_ENDPOINTS.jp.resourceBaseUrl!;
    const snapshotDb = await createMinimalExcelDb(990006);
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', async (input: string, options: RequestInit) => {
      const url = new URL(input, 'http://localhost');
      expect(url.origin).toBe('http://localhost');
      if (url.searchParams.get('url') === cnSnapshot.url) {
        requests.push('cn');
        return new Response('Missing', { status: 404 });
      }
      requests.push(url.pathname);
      if (url.pathname === '/api/ba/capabilities.json')
        return Response.json({ blueArchiveSync: true });
      expect(new Headers(options.headers).get('X-Onlystory-Sync')).toBe('1');
      const target = url.searchParams.get('url');
      if (target === DEFAULT_BA_ENDPOINTS.gl.serverInfoUrl && globalVersion)
        return Response.json({
          resourceBaseUrl: glRoot,
          version: globalVersion,
        });
      if (target === glRoot + '/TableBundles/TableCatalog.json')
        return Response.json({
          Table: { 'ExcelDB.db': { Size: translated.length, Crc: 43 } },
        });
      if (target === glRoot + '/TableBundles/ExcelDB.db')
        return new Response(new Uint8Array(translated));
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
        '/api/ba/catalog',
        'cn',
      ]);
      expect(
        getUserCatalogSnapshot().episodes.every(
          (e) => !e.textLocales?.includes('en'),
        ),
      ).toBe(true);
      globalVersion = 'new-GL';
      requests.length = 0;
      const upgrade = await runCatalogMetadataSync({
        ...options,
        trigger: 'startup',
      });
      expect(upgrade.games.ba).toMatchObject({
        addedEpisodes: 0,
        version: 'new-JP',
      });
      expect(requests).toEqual([
        '/api/ba/capabilities.json',
        '/api/ba/catalog',
        '/api/ba/catalog',
        '/api/ba/catalog',
        '/api/ba/database',
        'cn',
      ]);
      expect(getUserCatalogSnapshot().episodes).toMatchObject([
        { id: 'ba-jp-990006', textLocales: ['ja'] },
        { id: 'ba-jp-990005', textLocales: ['ja', 'en'] },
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
        '/api/ba/catalog',
        'cn',
      ]);
      // A new Global release can now fill the older JP episode as well.
      globalVersion = 'next-GL';
      translated = await createMinimalExcelDb(990006, true);
      requests.length = 0;
      const next = await runCatalogMetadataSync({
        ...options,
        trigger: 'startup',
      });
      expect(next.games.ba).toMatchObject({
        addedEpisodes: 0,
        version: 'new-JP',
        skippedUnchanged: false,
      });
      expect(
        requests.filter((path) => path === '/api/ba/database'),
      ).toHaveLength(1);
      expect(getUserCatalogSnapshot().episodes).toMatchObject([
        { id: 'ba-jp-990006', textLocales: ['ja', 'en'] },
        { id: 'ba-jp-990005', textLocales: ['ja', 'en'] },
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
    expect(result.episodes[0].textLocales).toEqual(['ja']);
    const gl = await createMinimalExcelDb(990002, true);
    await discoverAndImportBaLocalFolder(
      [new File([new Uint8Array(gl)], 'ExcelDB.db')],
      { region: 'gl' },
    );
    expect(getUserCatalogSnapshot().episodes[0]).toMatchObject({
      id: 'ba-jp-990002',
      textLocales: ['ja', 'en'],
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Running discovery directly respects existingIds deduplication
    const again = await discoverBaStoriesFromDatabase(dbBytes, {
      existingIds: new Set(['ba-jp-990002']),
    });
    expect(again.episodes).toHaveLength(0);
    expect(again.totalGroupsInDb).toBe(1);
  });

  it.each(['jp', 'gl'] as const)(
    'installs English on %s and upgrades an existing download offline',
    async (region) => {
      const group = 990087;
      const gl = await createMinimalExcelDb(group, true);
      const jp = await createMinimalExcelDb(group);
      const importFolder = (r: 'jp' | 'gl') =>
        discoverAndImportBaLocalFolder(
          [new File([new Uint8Array(r === 'jp' ? jp : gl)], 'ExcelDB.db')],
          { region: r },
        );
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          throw Error('unexpected network access');
        }),
      );
      await importFolder('gl');
      if (region === 'jp') await importFolder('jp');
      const { episodes, recipes } = getUserCatalogSnapshot();
      const episode = episodes.find(
        (e) => e.id === 'ba-' + region + '-' + group,
      )!;
      expect(episode.textLocales).toEqual(['ja', 'en']);
      const recipe = recipes[episode.id];
      if (recipe.kind !== 'ba-local') throw Error('Missing local recipe');
      const { cachedSource: source, cachedCharacters: names } = recipe;
      const english = japanEnglishSource(recipe);
      if (region === 'jp') {
        expect(english?.source.content[0].TextEn).toBe('New chapter');
        expect(source!.content[0].TextEn).toBeFalsy();
      }
      const { assets } = planBaChapterAssets({
        group,
        region,
        rows: source!.content,
        characters: names!.DataList,
        mediaCatalog: [],
        bundleCatalog: [],
      });
      const cache = new Map<string, Response>();
      vi.stubGlobal('window', { caches: {} });
      vi.stubGlobal('caches', {
        open: async () => ({
          put: async (key: string, value: Response) => cache.set(key, value),
          match: async (key: string) => cache.get(key)?.clone(),
        }),
      });
      const install = (textLocales: string[], input = source) =>
        runBaWorker({
          recipe: {
            version: 2,
            group,
            tolerant: true,
            episode: { ...episode, textLocales },
            inputs: [],
            outputs: [],
            assets,
            inlineSource: { source: input, names, english },
          },
          files: [],
        });
      const original = { ...episode, textLocales: ['ja' as const] };
      await install(original.textLocales);
      const before = await loadEpisode(original, true);
      expect(before.nodes[1].text.en).toBe('');
      const upgraded = await loadEpisode(episode);
      expect(upgraded.nodes[1].text.en).toBe('Welcome, [USERNAME]!');
      expect(upgraded.nodes[1].playerName?.fallbackLocales?.en).toBe('Sensei');
      expect(upgraded.nodes[1].scene.textPausesLocales?.en).toEqual([
        { offset: 8, delay: 300 },
      ]);
      expect(upgraded.renderer?.payload).toMatchObject({
        rowLocales: { en: ['New chapter', 'Welcome,[wa:300] [USERNAME]!'] },
      });
      expect(upgraded.nodes.map((n) => n.id)).toEqual(
        before.nodes.map((n) => n.id),
      );
      const sceneUrl = episode.content!.sceneUrl!;
      const scene = await cache.get(sceneUrl)!.clone().json();
      scene.steps[1].rows[0].TextJp = 'changed';
      cache.set(sceneUrl, Response.json(scene));
      const changed = await loadEpisode(episode, true);
      expect(changed.textLocales).toEqual(['ja']);
      expect(changed.nodes[0].text.en).toBe('');
      await install(episode.textLocales!);
      const installed = await loadEpisode(episode, true);
      expect(installed.nodes).toEqual(upgraded.nodes);
      expect(installed.renderer?.payload).toEqual(upgraded.renderer?.payload);
      expect(
        await cache.get(episode.content!.url)!.clone().json(),
      ).toMatchObject({
        rowLocales: { en: ['New chapter', 'Welcome,[wa:300] [USERNAME]!'] },
      });
      if (region === 'jp') {
        // This installed chapter already includes English. Its JP version
        // stays unchanged through a failed, cancelled, then successful sync.
        const extractBaCatalog = vi.fn(async () => ({
          groupRows: [
            [
              group,
              ['#title;新篇章', '#na;欢迎，[wa:200][USERNAME]老师！'].map(
                (ScriptKr) => ({ GroupId: group, SelectionGroup: 0, ScriptKr }),
              ),
            ],
          ] as [number, Record<string, unknown>[]][],
          allGroupIds: [group],
          characters: [],
          localizeEntries: [],
          modes: [],
          eventSeasons: [],
          eventScenarios: [],
          backgrounds: [],
          bgm: [],
          transitions: [],
          totalGroupsInDb: 1,
        }));
        const sync = () =>
          syncBaLiveCatalog({
            versionCheck: {
              upToDate: true,
              currentVersion: 'same',
              latestVersion: 'same',
              resourceBaseUrl: '',
              tableCatalogUrl: '',
              mediaCatalogUrl: '',
              bundleCatalogUrl: '',
            },
            extractBaCatalog,
          });
        extractBaCatalog.mockRejectedValueOnce(Error('offline'));
        expect((await sync()).skipped).toBe(true);
        extractBaCatalog.mockRejectedValueOnce(
          new DOMException('Cancelled', 'AbortError'),
        );
        await expect(sync()).rejects.toMatchObject({ name: 'AbortError' });
        expect(getDynamicRecipe(episode.id)).toBe(recipe);
        expect(await sync()).toMatchObject({
          skipped: false,
          discoveredEpisodes: 0,
        });
        const current = getUserCatalogSnapshot();
        const updated = current.episodes.find((e) => e.id === episode.id)!;
        expect(updated.textLocales).toEqual(['ja', 'en', 'zh-CN']);
        const translation = await loadEpisode(updated);
        expect(translation.nodes[1].text).toEqual({
          ja: 'ようこそ、先生！',
          en: 'Welcome, [USERNAME]!',
          'zh-CN': '欢迎，[USERNAME]老师！',
        });
        expect(translation.nodes[1].scene.textPausesLocales?.['zh-CN']).toEqual(
          [{ offset: 3, delay: 200 }],
        );
        expect(translation.nodes[1].scene.textPausesLocales?.en).toEqual([
          { offset: 8, delay: 300 },
        ]);
        expect(translation.nodes.map((n) => n.id)).toEqual(
          before.nodes.map((n) => n.id),
        );
        expect(await cache.get(sceneUrl)!.clone().json()).not.toHaveProperty([
          'rowLocales',
          'zh-CN',
        ]);
        expect((await sync()).skipped).toBe(true);
        expect(extractBaCatalog).toHaveBeenCalledTimes(3);
        const synced = current.recipes[episode.id];
        if (synced.kind !== 'ba-local') throw Error('Missing local recipe');
        await install(updated.textLocales!, synced.cachedSource);
        expect((await loadEpisode(updated, true)).nodes).toEqual(
          translation.nodes,
        );
        expect(await cache.get(sceneUrl)!.clone().json()).toMatchObject({
          rowLocales: { 'zh-CN': ['新篇章', '欢迎，[wa:200][USERNAME]老师！'] },
        });
      }
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('checks Global translations after joining event parts and rejects incomplete dialogue, speakers and choices', async () => {
    const row = (
      GroupId: number,
      TextEn: string,
      ScriptKr = '#na;話',
      TextJp = '話',
    ) => ({ GroupId, ScriptKr, TextJp, TextEn, SelectionGroup: 0 });
    const groupRows: [number, Record<string, unknown>[]][] = [
      [991001, [row(991001, 'Opening', '#title;序', '序')]],
      [991002, [row(991002, '')]],
      [991003, [row(991003, 'Hello', '1;미지;01;Hi')]],
      [991004, [row(991004, '[s2] No', '[s1] yes', '[s1] はい')]],
      [991005, [row(991005, '[wa:100]')]],
      [
        991006,
        [
          row(991006, 'Hello', '1;린;01;Hi'),
          row(991006, '[s] Yes', '[s] yes', '[s] はい'),
        ],
      ],
    ];
    const sync = () =>
      syncBaLiveCatalog({
        force: true,
        region: 'gl',
        desktopFetch: async () => {
          throw Error('Upstream source returned HTTP 404');
        },
        extractBaCatalog: async () => ({
          groupRows: structuredClone(groupRows),
          allGroupIds: groupRows.map(([id]) => id),
          characters: [{ NameKR: '린', NameJP: 'リン', NameEN: 'Rin' }],
          localizeEntries: [],
          modes: [],
          eventSeasons: [],
          eventScenarios: [
            { EventContentId: 900, ScenarioGroupId: [991001, 991002] },
          ],
          backgrounds: [],
          bgm: [],
          transitions: [],
          totalGroupsInDb: groupRows.length,
        }),
      });
    await sync();
    const { episodes } = getUserCatalogSnapshot();
    expect(episodes).toHaveLength(5);
    expect(episodes[0].content?.continuation?.group).toBe(991002);
    expect(
      episodes.filter((e) => e.textLocales?.includes('en')).map((e) => e.id),
    ).toEqual(['ba-gl-991006']);
    groupRows[1][1][0].TextEn = 'Now translated';
    groupRows[4][1][0].TextEn = 'Revised story';
    groupRows[4][1][0].TextJp = '変更';
    const result = await sync();
    expect(result.discoveredEpisodes).toBe(0);
    expect(result.totalUserEpisodes).toBe(5);
    expect(
      getUserCatalogSnapshot()
        .episodes.filter((e) => e.textLocales?.includes('en'))
        .map((e) => e.id),
    ).toEqual(['ba-gl-991001', 'ba-gl-991006']);
  });

  it.each([
    [90000005, 1201, 'Theme_48_Intro'],
    [90000070, 1202, 'Theme_48_Verse'],
  ] as const)(
    'keeps Decagrammaton %i readable when a music segment is unavailable',
    async (group, Id, name) => {
      const { episodes, recipes } = await discoverBaStoriesFromDatabase(
        await createMinimalExcelDb(group),
      );
      const episode = episodes[0];
      const { cachedSource: source, cachedCharacters: names } =
        recipes[episode.id];
      Object.assign(source!.content[1], { BGMId: Id, BGName: 0 });
      const Path = 'Audio/BGM/' + name;
      const options = {
        group,
        rows: source!.content,
        characters: [],
        bundleCatalog: [],
        tables: { bgm: [{ Id, Path }] },
        mediaCatalog: [
          {
            name: name + '.ogg',
            path: Path + '.ogg',
            url: 'https://example.test/' + name + '.ogg',
            bytes: 1,
            crc: '0',
            assetType: 'media' as const,
          },
        ],
      };
      const plan = planBaChapterAssets(options);
      expect(plan.assets.sourceGaps).toBeUndefined();
      expect(plan.assets.music[Id]).toBeDefined();
      const transfer = (message: string, inputs = plan.inputs) =>
        downloadBaInputs(
          inputs,
          async () => {
            throw Error(message);
          },
          new AbortController().signal,
          () => {},
        );
      await expect(transfer('Catalog checksum mismatch')).rejects.toThrow(
        'checksum',
      );
      await expect(
        transfer(
          'HTTP 404',
          planBaChapterAssets({ ...options, group: 11000 }).inputs,
        ),
      ).rejects.toThrow('404');
      const { files, unavailableInputs } = await transfer(
        'Source returned HTTP 404',
      );
      const stored = new Map<string, Response>();
      const cache = {
        put: async (key: string, value: Response) => stored.set(key, value),
        match: async (key: string) => stored.get(key)?.clone(),
      } as unknown as Cache;
      vi.stubGlobal('caches', { open: async () => cache });
      const result = await runBaWorker({
        recipe: {
          ...plan,
          version: 2,
          group,
          episode,
          tolerant: true,
          requireComplete: true,
          inlineSource: { source, names },
        },
        files,
        unavailableInputs,
      });
      const scene = await (await cache.match(
        episode.content!.sceneUrl!,
      ))!.json();
      expect(scene.assets.music).toEqual({});
      expect(scene.omittedReferenceArt).toBeUndefined();
      expect(scene.assets.sourceGaps).toMatchObject([
        { group, row: 1, field: 'BGMId', value: Id },
      ]);
      expect(
        planBaChapterAssets({ ...options, mediaCatalog: [] }).assets.sourceGaps,
      ).toEqual(scene.assets.sourceGaps);
      const warning = vi.fn();
      await verifyBaReader(
        cache,
        episode,
        result.installationFiles,
        undefined,
        warning,
      );
      expect(warning).toHaveBeenCalledWith([
        expect.stringContaining('without music'),
      ]);
      const row = scene.steps
        .flatMap((step: { rows: BaRow[] }) => step.rows)
        .find((row: BaRow) => row.BGMId === Id);
      expect(
        applyBaRow({ ...initialBaState(), music: 96 }, row, scene.assets).music,
      ).toBe(999);
    },
  );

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
      // Old tolerant downloads persisted planned audio even when no media
      // made it into the installation. They must still open offline.
      const sceneUrl = episode.content!.sceneUrl!;
      const scene = await cache.get(sceneUrl)!.json();
      const media = sceneUrl.replace('scene.json', 'media/');
      scene.assets.music[242] = { url: media + 'bgm_242.ogg' };
      scene.assets.sounds.SE_Test = media + 'sfx_SE_Test.ogg';
      scene.assets.voices.JP_Test = media + 'voice_JP_Test.ogg';
      chapter.nodes[0].voice = scene.assets.voices.JP_Test;
      cache.set(sceneUrl, Response.json(scene));
      cache.set(episode.content!.url, Response.json(chapter));
      const loaded = await loadEpisode(episode, true);
      expect(loaded.nodes[0].voice).toBeUndefined();
      const payload = loaded.renderer!.payload as typeof scene;
      expect(payload.assets.music).toEqual({});
      expect(payload.assets.sounds).toEqual({});
      expect(payload.assets.voices).toEqual({});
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

  it('decrypts bundled current, snapshot and rotated SQLCipher keys while keeping custom endpoints and local imports isolated', async () => {
    const createSqlCipherPlainDb = async (groupId: number) => {
      const SQL = await loadSqlJs();
      // Start from an empty 4096-byte SQLite database with 80 reserved bytes per
      // page (SQLCipher 4 layout) so B-tree cells never occupy bytes 4016..4095.
      const seed = new SQL.Database();
      let initBytes: Uint8Array;
      try {
        seed.exec(
          'PRAGMA page_size = 4096; CREATE TABLE _t (x); DROP TABLE _t;',
        );
        initBytes = (seed as any).export() as Uint8Array;
      } finally {
        seed.close();
      }
      const reserved = new Uint8Array(initBytes);
      reserved[20] = 80; // reserved space per page
      const db = new SQL.Database(reserved);
      try {
        db.exec('VACUUM;');
        db.exec(
          'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
        );
        db.exec('CREATE TABLE ScenarioCharacterNameDBSchema (Bytes BLOB);');
        const row1 = encodeScenarioRowFlatBuffer({
          groupId,
          scriptKr: '#title;New Live Chapter',
          textJp: '新しい物語の始まり',
        });
        const stmt = (db as any).prepare(
          'INSERT INTO ScenarioScriptDBSchema (GroupId, Bytes) VALUES (?, ?)',
        );
        stmt.run([groupId, row1]);
        stmt.free();
        return (db as any).export() as Uint8Array;
      } finally {
        db.close();
      }
    };
    const encryptSqlCipher = (plainBytes: Uint8Array, keyHex: string) => {
      const paddedLen = Math.ceil(plainBytes.length / 4096) * 4096;
      const plain = Buffer.alloc(paddedLen);
      plain.set(plainBytes);
      const key = Buffer.from(keyHex, 'hex');
      const salt = Buffer.alloc(16, 17);
      const iv = Buffer.alloc(16, 23);
      const macKey = pbkdf2Sync(
        key,
        salt.map((b) => b ^ 0x3a),
        2,
        32,
        'sha512',
      );
      const encrypted = Buffer.alloc(paddedLen);
      for (let pageNo = 1; pageNo <= paddedLen / 4096; pageNo++) {
        const base = (pageNo - 1) * 4096;
        const offset = pageNo === 1 ? 16 : 0;
        const cipher = createCipheriv('aes-256-cbc', key, iv);
        cipher.setAutoPadding(false);
        encrypted.set(
          Buffer.concat([
            cipher.update(plain.subarray(base + offset, base + 4016)),
            cipher.final(),
          ]),
          base + offset,
        );
        encrypted.set(iv, base + 4016);
        const number = Buffer.alloc(4);
        number.writeUInt32LE(pageNo);
        const mac = createHmac('sha512', macKey)
          .update(encrypted.subarray(base + offset, base + 4032))
          .update(number)
          .digest();
        encrypted.set(mac, base + 4032);
      }
      encrypted.set(salt);
      return new Uint8Array(encrypted);
    };

    const plainDb = await createSqlCipherPlainDb(990041);
    const liveKey = BUNDLED_BA_DATABASE_KEYS.jp[0];
    const snapshotKey = BUNDLED_BA_DATABASE_KEYS.jp[1];
    const rotatedKey = 'b'.repeat(64);

    // 1. Current bundled JP 1.76 key works without hitting remote key endpoints.
    const remote = vi.fn(async () => rotatedKey);
    const liveResult = await discoverBaStoriesFromDatabase(
      encryptSqlCipher(plainDb, liveKey),
      { region: 'jp', readDatabaseKey: remote },
    );
    expect(liveResult.episodes.map((e) => e.id)).toEqual(['ba-jp-990041']);
    expect(remote).not.toHaveBeenCalled();

    // 2. Pinned JP 1.73 snapshot key also works offline (including local folder imports).
    const snapshotResult = await discoverBaStoriesFromDatabase(
      encryptSqlCipher(plainDb, snapshotKey),
      { region: 'jp', sourceKind: 'ba-local', readDatabaseKey: remote },
    );
    expect(snapshotResult.episodes.map((e) => e.id)).toEqual(['ba-jp-990041']);
    expect(remote).not.toHaveBeenCalled();

    // 3. Future rotated key resolves via readDatabaseKey / desktopFetch on live sync.
    const rotatedEncrypted = encryptSqlCipher(plainDb, rotatedKey);
    const rotatedViaLibrary = await discoverBaStoriesFromDatabase(
      rotatedEncrypted,
      { region: 'jp', readDatabaseKey: remote },
    );
    expect(rotatedViaLibrary.episodes.map((e) => e.id)).toEqual([
      'ba-jp-990041',
    ]);
    expect(remote).toHaveBeenCalledWith('jp');

    const desktopFetch = vi.fn(async (url: string) => {
      expect(url).toBe('https://ba.zmkimu.com/jp');
      return {
        bytes: new TextEncoder().encode(rotatedKey + '\n'),
        status: 200,
        contentType: 'text/plain',
      };
    });
    const rotatedViaDesktop = await discoverBaStoriesFromDatabase(
      rotatedEncrypted,
      { region: 'jp', desktopFetch },
    );
    expect(rotatedViaDesktop.episodes.map((e) => e.id)).toEqual([
      'ba-jp-990041',
    ]);
    expect(desktopFetch).toHaveBeenCalledTimes(1);

    // 4. Local folder imports never hit remote key pointers on unknown keys.
    const localRemote = vi.fn(async () => rotatedKey);
    await expect(
      discoverBaStoriesFromDatabase(rotatedEncrypted, {
        region: 'jp',
        sourceKind: 'ba-local',
        readDatabaseKey: localRemote,
      }),
    ).rejects.toThrow(/authentication failed at page 1/);
    expect(localRemote).not.toHaveBeenCalled();

    // 4b. Bundled live sync explains key rotation clearly if remote key is not yet updated.
    await expect(
      discoverBaStoriesFromDatabase(rotatedEncrypted, {
        region: 'jp',
        gameVersion: 'JP 1.77',
        readDatabaseKey: vi.fn(async () => liveKey),
      }),
    ).rejects.toThrow(
      /Blue Archive updated its database encryption key for JP 1\.77/,
    );

    // 5. Custom endpoints use only their configured key (no bundled or remote substitution).
    importCustomBaEndpoint({
      ...DEFAULT_BA_ENDPOINTS.jp,
      excelDbKey: 'c'.repeat(64),
    });
    const customRemote = vi.fn(async () => liveKey);
    await expect(
      discoverBaStoriesFromDatabase(encryptSqlCipher(plainDb, liveKey), {
        region: 'jp',
        readDatabaseKey: customRemote,
      }),
    ).rejects.toThrow(/authentication failed at page 1/);
    expect(customRemote).not.toHaveBeenCalled();
  });

  it('decodes JP 1.76 ScenarioModeDBSchema rows with inserted EchelonRecommendPresetId', async () => {
    const SQL = await loadSqlJs();
    const db = new SQL.Database();
    try {
      db.exec(
        'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
      );
      db.exec('CREATE TABLE ScenarioCharacterNameDBSchema (Bytes BLOB);');
      db.exec('CREATE TABLE ScenarioModeDBSchema (Bytes BLOB);');
      db.exec('CREATE TABLE LocalizeDBSchema (Bytes BLOB);');

      const frontGroup = 221999;
      const backGroup = 221998;
      const insertScript = (db as any).prepare(
        'INSERT INTO ScenarioScriptDBSchema (GroupId, Bytes) VALUES (?, ?)',
      );
      insertScript.run([
        frontGroup,
        encodeScenarioRowFlatBuffer({
          groupId: frontGroup,
          scriptKr: '',
          textJp: '前編テキスト',
        }),
      ]);
      insertScript.run([
        backGroup,
        encodeScenarioRowFlatBuffer({
          groupId: backGroup,
          scriptKr: '',
          textJp: '後編テキスト',
        }),
      ]);
      insertScript.free();

      // Encode a JP 1.76 ScenarioModeExcel FlatBuffer where field 15 is
      // EchelonRecommendPresetId, field 18 is FieldDateId (Int64, NOT a vector),
      // and field 19 is BackScenarioGroupId (Int64[]). Under the 1.73 schema
      // reading field 18 as an Int64[] throws an out-of-bounds DataView error.
      const buf = new Uint8Array(512);
      const v = new DataView(buf.buffer);
      const vtOffset = 4;
      const numFields = 20;
      const vtSize = 4 + numFields * 2;
      const tableOffset = 64;
      v.setUint32(0, tableOffset, true);
      v.setUint16(vtOffset, vtSize, true);
      v.setUint16(vtOffset + 2, 96, true);
      v.setInt32(tableOffset, tableOffset - vtOffset, true);
      // [0] ModeId = 221999 (Int64 @+8)
      v.setUint16(vtOffset + 4 + 0 * 2, 8, true);
      v.setBigInt64(tableOffset + 8, 221999n, true);
      // [1] ModeType = 1 (Main, Int32 @+16)
      v.setUint16(vtOffset + 4 + 1 * 2, 16, true);
      v.setInt32(tableOffset + 16, 1, true);
      // [4] VolumeId = 3 (Int64 @+24)
      v.setUint16(vtOffset + 4 + 4 * 2, 24, true);
      v.setBigInt64(tableOffset + 24, 3n, true);
      // [5] ChapterId = 1 (Int64 @+32)
      v.setUint16(vtOffset + 4 + 5 * 2, 32, true);
      v.setBigInt64(tableOffset + 32, 1n, true);
      // [6] EpisodeId = 99 (Int64 @+40)
      v.setUint16(vtOffset + 4 + 6 * 2, 40, true);
      v.setBigInt64(tableOffset + 40, 99n, true);
      // [9] Open = true (Byte @+48)
      v.setUint16(vtOffset + 4 + 9 * 2, 48, true);
      v.setUint8(tableOffset + 48, 1);
      // [12] FrontScenarioGroupId = [frontGroup] (uoffset @+52)
      const vecFront = tableOffset + 96;
      v.setUint16(vtOffset + 4 + 12 * 2, 52, true);
      v.setUint32(tableOffset + 52, vecFront - (tableOffset + 52), true);
      v.setUint32(vecFront, 1, true);
      v.setBigInt64(vecFront + 4, BigInt(frontGroup), true);
      // [18] FieldDateId = 90101040 (large Int64 @+56 that breaks 1.73 vector read)
      v.setUint16(vtOffset + 4 + 18 * 2, 56, true);
      v.setBigInt64(tableOffset + 56, 90101040n, true);
      // [19] BackScenarioGroupId = [backGroup] (uoffset @+64)
      const vecBack = vecFront + 16;
      v.setUint16(vtOffset + 4 + 19 * 2, 64, true);
      v.setUint32(tableOffset + 64, vecBack - (tableOffset + 64), true);
      v.setUint32(vecBack, 1, true);
      v.setBigInt64(vecBack + 4, BigInt(backGroup), true);

      const insertMode = (db as any).prepare(
        'INSERT INTO ScenarioModeDBSchema (Bytes) VALUES (?)',
      );
      insertMode.run([buf.slice(0, vecBack + 16)]);
      // Also include one malformed row to confirm per-row error isolation.
      insertMode.run([new Uint8Array([0, 0, 0, 0])]);
      insertMode.free();

      const exported = (db as any).export() as Uint8Array;
      const result = await discoverBaStoriesFromDatabase(exported, {
        region: 'jp',
      });
      const mainEpisodes = result.episodes.filter(
        (ep) => ep.category === 'Main story',
      );
      expect(mainEpisodes.map((ep) => ep.id)).toEqual([
        `ba-jp-${frontGroup}`,
        `ba-jp-${backGroup}`,
      ]);
      expect(mainEpisodes[0].collectionId).toBe('ba-jp-main-vol-3-ch-1');
    } finally {
      db.close();
    }
  });

  it('auto-probes further shifted BackScenarioGroupId slots (+2) without an app update', async () => {
    const SQL = await loadSqlJs();
    const db = new SQL.Database();
    try {
      db.exec(
        'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
      );
      db.exec('CREATE TABLE ScenarioCharacterNameDBSchema (Bytes BLOB);');
      db.exec('CREATE TABLE ScenarioModeDBSchema (Bytes BLOB);');

      const frontGroup = 222100;
      const backGroup = 222105;
      const insertScript = (db as any).prepare(
        'INSERT INTO ScenarioScriptDBSchema (GroupId, Bytes) VALUES (?, ?)',
      );
      insertScript.run([
        frontGroup,
        encodeScenarioRowFlatBuffer({
          groupId: frontGroup,
          scriptKr: '',
          textJp: '前編',
        }),
      ]);
      insertScript.run([
        backGroup,
        encodeScenarioRowFlatBuffer({
          groupId: backGroup,
          scriptKr: '',
          textJp: '後編',
        }),
      ]);
      insertScript.free();

      // Simulate a future JP 1.77+ shift where BackScenarioGroupId moves to index 20 (+2)
      // while indices 18 and 19 hold non-vector scalars.
      const buf = new Uint8Array(512);
      const v = new DataView(buf.buffer);
      const vtOffset = 4;
      const numFields = 21;
      const vtSize = 4 + numFields * 2;
      const tableOffset = 64;
      v.setUint32(0, tableOffset, true);
      v.setUint16(vtOffset, vtSize, true);
      v.setUint16(vtOffset + 2, 104, true);
      v.setInt32(tableOffset, tableOffset - vtOffset, true);
      v.setUint16(vtOffset + 4 + 0 * 2, 8, true);
      v.setBigInt64(tableOffset + 8, 222100n, true);
      v.setUint16(vtOffset + 4 + 1 * 2, 16, true);
      v.setInt32(tableOffset + 16, 1, true);
      v.setUint16(vtOffset + 4 + 4 * 2, 24, true);
      v.setBigInt64(tableOffset + 24, 3n, true);
      v.setUint16(vtOffset + 4 + 5 * 2, 32, true);
      v.setBigInt64(tableOffset + 32, 2n, true);
      v.setUint16(vtOffset + 4 + 6 * 2, 40, true);
      v.setBigInt64(tableOffset + 40, 1n, true);
      v.setUint16(vtOffset + 4 + 9 * 2, 48, true);
      v.setUint8(tableOffset + 48, 1);
      const vecFront = tableOffset + 104;
      v.setUint16(vtOffset + 4 + 12 * 2, 52, true);
      v.setUint32(tableOffset + 52, vecFront - (tableOffset + 52), true);
      v.setUint32(vecFront, 1, true);
      v.setBigInt64(vecFront + 4, BigInt(frontGroup), true);
      v.setUint16(vtOffset + 4 + 18 * 2, 56, true);
      v.setBigInt64(tableOffset + 56, 90101040n, true);
      v.setUint16(vtOffset + 4 + 19 * 2, 64, true);
      v.setBigInt64(tableOffset + 64, 90101041n, true);
      const vecBack = vecFront + 16;
      v.setUint16(vtOffset + 4 + 20 * 2, 72, true);
      v.setUint32(tableOffset + 72, vecBack - (tableOffset + 72), true);
      v.setUint32(vecBack, 1, true);
      v.setBigInt64(vecBack + 4, BigInt(backGroup), true);

      const insertMode = (db as any).prepare(
        'INSERT INTO ScenarioModeDBSchema (Bytes) VALUES (?)',
      );
      insertMode.run([buf.slice(0, vecBack + 16)]);
      insertMode.free();

      const exported = (db as any).export() as Uint8Array;
      const result = await discoverBaStoriesFromDatabase(exported, {
        region: 'jp',
      });
      const mainEpisodes = result.episodes.filter(
        (ep) => ep.category === 'Main story',
      );
      expect(mainEpisodes.map((ep) => ep.id)).toEqual([
        `ba-jp-${frontGroup}`,
        `ba-jp-${backGroup}`,
      ]);
    } finally {
      db.close();
    }
  });
});

it('selects the current JP sound archive by bundle name and extracts clips by name', async () => {
  const { liveSoundPacks } = await import('./ba/live-sounds');
  const member =
    'prologdepengroup-assets-_mx-addressableasset-audio-_mxprolog-2025-07-02_assets_all_deadbeef.bundle';
  const bundleCatalog = parseBaBundleCatalog(
    {
      FullPatchPacks: [
        {
          PackName: 'FullPatch_Prologue_013.zip',
          PackSize: 100,
          Crc: 123,
          BundleFiles: [{ Name: member }],
        },
      ],
    },
    'https://prod-clientpatch.bluearchiveyostar.com/test',
  );
  const plan = planBaChapterAssets({
    group: 990001,
    rows: [
      {
        ScriptKr: '#1;em;[!]\n#2;em;[?]',
        Sound: 'SFX_Emoticon_Motion_Exclaim',
      },
    ],
    characters: [],
    bundleCatalog,
    mediaCatalog: [],
    soundPacks: liveSoundPacks(bundleCatalog),
  });
  expect(plan.inputs).toHaveLength(1);
  expect(plan.outputs).toEqual(
    ['Exclaim', 'Question'].map((name) =>
      expect.objectContaining({
        kind: 'vorbis',
        member,
        input: 0,
        name: 'SFX_Emoticon_Motion_' + name,
      }),
    ),
  );
  // The public planner also accepts mutable catalogs supplied by callers.
  bundleCatalog.length = 0;
  expect(liveSoundPacks(bundleCatalog).size).toBe(0);
});

it('reuses immutable recipe indexes and re-reads caller-owned tables', () => {
  const readName = vi.fn(() => 1);
  const readActor = vi.fn(() => 'Actor');
  const table = [
    {
      get Name() {
        return readName();
      },
      Id: 2,
      BGFileName: 'Campus',
      Path: 'Theme',
    },
  ];
  const characters = [
    {
      get NameKR() {
        return readActor();
      },
      NameJP: 'Alice',
    },
  ];
  const params = {
    group: 990001,
    rows: [{ BGName: 1, BGMId: 2, ScriptKr: '1;Actor;01' }],
    characters,
    tables: { backgrounds: table, bgm: table },
    mediaCatalog: [],
    bundleCatalog: [],
  };
  for (const group of [990001, 990002]) {
    const plan = planBaChapterAssets({
      ...params,
      group,
      reuseTableIndexes: true,
    });
    expect(plan.missing).toEqual([
      { kind: 'background', reference: 'Campus' },
      { kind: 'bgm', reference: 'Theme' },
    ]);
    expect(plan.assets.characters.Actor.name).toBe('Alice');
  }
  expect(readName).toHaveBeenCalledOnce();
  expect(readActor).toHaveBeenCalledOnce();

  table[0] = { Name: 3, Id: 4, BGFileName: 'Other', Path: 'Other' };
  characters[0] = { NameKR: 'Other', NameJP: 'Other' };
  const refreshed = planBaChapterAssets(params);
  expect(refreshed.assets.characters.Actor.name).toBe('Actor');
  expect(refreshed.missing).toContainEqual({
    kind: 'background',
    reference: '1',
  });
});

it('shares both catalogs when queued chapters fail during asset planning', async () => {
  await resetUserCatalogForTests();
  try {
    const root = 'https://prod-clientpatch.bluearchiveyostar.com/test-cache';
    const mediaUrl = `${root}/MediaResources/Catalog/MediaCatalog.json`;
    const bundleUrl = `${root}/Android_PatchPack/BundlePackingInfo.json`;
    const makeEp = (group: number) => ({
      id: `ba-jp-${group}`,
      game: 'ba' as const,
      story: 'Cache Test',
      title: `Episode ${group}`,
      description: 'Test',
      category: 'Event' as const,
      order: group,
      date: '2026-12-01',
      minutes: 1,
      availability: 'remote' as const,
      capabilities: [],
      origin: 'game' as const,
      acquisition: 'ba-live-v1' as const,
      userDiscovered: true,
      collectionId: 'ba-jp-event-cache',
      textLocales: ['ja' as const],
      entryNodeId: `${group}:0`,
      content: {
        url: `/private/ba-live/${group}/chapter.json`,
        count: 1,
        format: 'ba-text-v1' as const,
        sceneUrl: `/private/ba-live/${group}/scene.json`,
      },
      renderer: { id: 'ba-scene' as const, payload: null },
      assets: [],
      nodes: [],
    });
    const ep1 = makeEp(990101);
    const ep2 = makeEp(990102);
    const sharedChars = { DataList: [] };
    const sharedTables = {
      backgrounds: [{ Name: 1001, BGFileName: 'BG_Missing' }],
      bgm: [],
      transitions: [],
    };
    const makeRecipe = (episode: typeof ep1) => ({
      kind: 'ba-live' as const,
      episodeId: episode.id,
      group: episode.order,
      region: 'jp' as const,
      gameVersion: '1',
      resourceBaseUrl: root,
      mediaCatalogUrl: mediaUrl,
      bundleCatalogUrl: bundleUrl,
      contentUrl: episode.content.url,
      sceneUrl: episode.content.sceneUrl,
      cachedSource: {
        GroupId: episode.order,
        content: [{ BGName: 1001, TextJp: episode.title }],
      },
      cachedCharacters: sharedChars,
      cachedTables: sharedTables,
    });
    await upsertUserCatalog({
      episodes: [ep1, ep2],
      recipes: {
        [ep1.id]: makeRecipe(ep1),
        [ep2.id]: makeRecipe(ep2),
      },
    });
    let mediaFetches = 0;
    let bundleFetches = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      const target = String(url);
      if (target === mediaUrl) {
        mediaFetches++;
        return Response.json({
          Table: {
            other: {
              path: 'MediaResources/BG_Other.jpg',
              FileName: 'BG_Other.jpg',
              Bytes: 10,
              Crc: 123,
            },
          },
        });
      }
      if (target === bundleUrl) {
        bundleFetches++;
        return Response.json({
          FullPatchPacks: [
            {
              PackName: 'test.zip',
              PackSize: 123,
              Crc: 45,
              BundleFiles: [{ Name: 'test.bundle' }],
            },
          ],
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;

    await Promise.all(
      [ep1, ep2].map((episode) =>
        expect(
          importDynamicBaChapter(
            episode,
            undefined,
            new AbortController().signal,
            () => {},
            { fetchImpl },
          ),
        ).rejects.toThrow(/Missing Blue Archive background/),
      ),
    );

    expect(mediaFetches).toBe(1);
    expect(bundleFetches).toBe(1);
  } finally {
    await resetUserCatalogForTests();
  }
});

it('binds newer scenario sounds and case-sensitive clip names to the original script key', async () => {
  const { liveSoundPacks } = await import('./ba/live-sounds');
  const members = [
    'audio-sfx_scenarioeffect-_mxload-audio-2026-10-29_assets_all_111.bundle',
    'prologgroup-assets-_mx-addressableasset-audio-sfx_scenarioeffect-_mxprolog-2025-07-02_assets_all_222.bundle',
  ];
  const bundleCatalog = parseBaBundleCatalog(
    {
      FullPatchPacks: [
        {
          PackName: 'FullPatch_589.zip',
          PackSize: 20,
          Crc: 2,
          BundleFiles: members.map((Name) => ({ Name })),
        },
      ],
    },
    'https://prod-clientpatch.bluearchiveyostar.com/test',
  );
  const plan = planBaChapterAssets({
    group: 990001,
    rows: [
      { ScriptKr: '', Sound: 'SE_SpreadFan_02' },
      { ScriptKr: '', Sound: 'SE_Footstep_02' },
    ],
    characters: [],
    bundleCatalog,
    mediaCatalog: [],
    soundPacks: liveSoundPacks(bundleCatalog),
  });
  expect(plan.outputs).toEqual([
    expect.objectContaining({ name: 'SE_SpreadFan_02' }),
    expect.objectContaining({ name: 'SE_FootStep_02' }),
  ]);
  expect(plan.assets.sounds.SE_Footstep_02).toBeTruthy();
});
