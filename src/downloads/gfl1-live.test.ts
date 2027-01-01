import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearGfl1SessionCaches,
  diffGfl1Catalog,
  downloadDynamicGfl1Chapter,
  extractGfl1AudioCues,
  extractGfl1BackgroundIds,
  extractGfl1ExpressionRequests,
  GFL1_DATA_BASE,
  parseGfl1AudioTemplate,
  parseGfl1LabelTable,
  syncGfl1LiveCatalog,
} from './gfl1-live';
import { extractAcbStreams, parseAfs2, parseCriUtfTable } from './gfl1/cri-acb';
import { decodeGfl1Story } from '../playback/gfl1/story';
import { passageUrl, startSave } from '../model';
import { groupStoryEvents, storySections } from '../catalog';
import {
  hasOnlineSource,
  isDynamicGfl1,
  type SourceFetchOptions,
} from './providers';
import { runCatalogMetadataSync } from './startup-sync';
import {
  clearUserCatalog,
  getUserCatalogSnapshot,
  removeUserEpisodes,
} from './user-catalog';

function createMemoryCache(): Cache {
  const store = new Map<string, Response>();
  return {
    async match(request: RequestInfo | URL) {
      const key = typeof request === 'string' ? request : String(request);
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(request: RequestInfo | URL, response: Response) {
      const key = typeof request === 'string' ? request : String(request);
      store.set(key, response.clone());
    },
  } as unknown as Cache;
}

describe('GFL1 live catalog & downloader', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(async () => {
    clearGfl1SessionCaches();
    await clearUserCatalog();
  });

  it('parses label and audio template tables', () => {
    const labels = parseGfl1LabelTable(
      '\ufeffstory_playback-10000002,Chapter 1\nstory_util-20000001,1-1, First Contact\n',
    );
    expect(labels['story_playback-10000002']).toBe('Chapter 1');
    expect(labels['story_util-20000001']).toBe('1-1, First Contact');

    const audio = parseGfl1AudioTemplate(
      'AudioBGM|BGM_Frontline|GUN_Frontline_loop|BGM // comment\nAudioBT|SE_Gunshot|SE_Gunshot|AVG\n',
    );
    expect(audio.bgm.get('BGM_Frontline')).toEqual({
      stream: 'GUN_Frontline_loop',
      bank: 'BGM',
    });
    expect(audio.sfx.get('SE_Gunshot')).toEqual({
      stream: 'SE_Gunshot',
      bank: 'AVG',
    });
  });

  it('extracts background, portrait, and audio requests from AVG scripts', () => {
    const script = [
      '()||<BIN>1</BIN><BGM>BGM_Frontline</BGM>Opening narration',
      'M4A1(0);AR15(2)||<Speaker>M4A1</Speaker><SE1>SE_Gunshot</SE1>Ready!',
      '()||<Pic>M4A1(3)</Pic><CG>1, 4</CG><SE2>Stop_SE</SE2>Flash!',
    ].join('\n');

    expect(extractGfl1BackgroundIds(script)).toEqual([1, 4]);
    const exprs = extractGfl1ExpressionRequests(script);
    expect([...(exprs.get('M4A1') ?? [])].sort()).toEqual([0, 3]);
    expect([...(exprs.get('AR15') ?? [])]).toEqual([2]);
    expect(extractGfl1AudioCues(script)).toEqual({
      bgm: ['BGM_Frontline'],
      sfx: ['SE_Gunshot'],
    });
  });

  it('diffs main story and event collections with stable slugs and skips existing IDs', () => {
    const diff = diffGfl1Catalog({
      playbackRows: [
        {
          id: 2,
          story_campaign_id: '1',
          name: 'story_playback-10000002',
          type: 1,
          order: 2,
          campaign_sub_name: 'story_playback-50000002',
        },
        {
          id: 10,
          story_campaign_id: '-1',
          name: 'story_playback-10000010',
          type: 2,
          order: 10,
          campaign_sub_name: 'story_playback-50000010',
        },
        {
          id: 26,
          story_campaign_id: '-48',
          name: 'story_playback-10000026',
          type: 2,
          order: 26,
        },
      ],
      storyRows: [
        {
          id: 10,
          campaign: 1,
          title: 'story_util-1',
          start: '1-1-1',
          end: '1-1-2',
          story_playback_sub_id: 1,
        },
        {
          id: 20,
          campaign: -1,
          title: 'story_util-2',
          start: '-1-1-1',
          story_playback_sub_id: 1,
        },
        {
          id: 30,
          campaign: -48,
          title: 'story_util-3',
          start: '-48-1-1',
          story_playback_sub_id: 1,
        },
      ],
      labels: {
        'story_playback-10000002': 'Awakening',
        'story_playback-50000002': 'Normal;Emergency',
        'story_playback-10000010': 'Operation Cube',
        'story_playback-50000010': 'Main',
        'story_playback-10000026': 'Poincar\u00c3\u00a9 Recurrence',
        'story_util-1': '1-1',
        'story_util-2': 'E1-1',
        'story_util-3': 'PR-1',
      },
      existingIds: new Set(['gfl1-1-1-1']),
      version: 'test-v1',
    });

    expect(diff.episodes.map((e) => e.id)).toEqual([
      'gfl1-1-1-2',
      'gfl1--1-1-1',
      'gfl1--48-1-1',
    ]);
    expect(diff.episodes[0].collectionId).toBe('gfl1-chapter-1-normal');
    expect(diff.episodes[0].category).toBe('Main story');
    expect(diff.episodes[1].collectionId).toBe('gfl1-operation-cube');
    expect(diff.episodes[1].category).toBe('Event');
    expect(diff.episodes[2].story).toBe('Poincaré Recurrence');
    expect(isDynamicGfl1(diff.episodes[1])).toBe(true);
    expect(hasOnlineSource(diff.episodes[1])).toBe(true);
    expect(diff.recipes['gfl1--1-1-1']?.script).toBe('-1-1-1');
    const grouped = groupStoryEvents(diff.episodes);
    expect(storySections(grouped[0]).length).toBeGreaterThan(0);
    expect(passageUrl(diff.episodes[1], startSave(diff.episodes[1]))).toContain(
      '/read/gfl1/gfl1--1-1-1',
    );
  });

  function gfl1Fetch(): typeof fetch {
    const responses = new Map<string, string>([
      [
        `${GFL1_DATA_BASE}version.json`,
        JSON.stringify({ data_version: 'v42' }),
      ],
      [
        `${GFL1_DATA_BASE}stc/story_playback.json`,
        JSON.stringify([
          {
            id: 10,
            story_campaign_id: '-1',
            name: 'story_playback-10000010',
            type: 2,
            order: 10,
            campaign_sub_name: 'story_playback-50000010',
          },
        ]),
      ],
      [
        `${GFL1_DATA_BASE}stc/story_util.json`,
        JSON.stringify([
          {
            id: 20,
            campaign: -1,
            title: 'story_util-2',
            start: '-1-1-99999',
            end: '-1-1-99998',
            story_playback_sub_id: 1,
          },
        ]),
      ],
      [
        `${GFL1_DATA_BASE}asset/table/story_playback.txt`,
        'story_playback-10000010,Operation Cube\nstory_playback-50000010,Main\n',
      ],
      [`${GFL1_DATA_BASE}asset/table/story_util.txt`, 'story_util-2,E1-1\n'],
      [
        `${GFL1_DATA_BASE}asset/avgtxt/-1-1-99999.txt`,
        '()||<BIN>0</BIN><Speaker>Kalina</Speaker>:Welcome to Operation Cube, Commander!\n()||<BIN>1</BIN>:Mission briefing complete.\n',
      ],
      [`${GFL1_DATA_BASE}asset/avgtxt/profiles.txt`, 'black\nwhite\n'],
      [
        `${GFL1_DATA_BASE}resdata_no_hash.json`,
        JSON.stringify({
          resVison: '42',
          resUrl: 'http://gfus-cdn.sunborngame.com/android/',
          BaseAssetBundles: [],
          AddAssetBundles: [],
          bytesData: [],
        }),
      ],
    ]);

    return async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = responses.get(url);
      if (body === undefined) return new Response('Not found', { status: 404 });
      return new Response(body, { status: 200 });
    };
  }

  it('validates each Android catalog candidate and never publishes stale or mixed releases', async () => {
    vi.stubGlobal('window', { onlystoryDesktop: { platform: 'android' } });
    const source = gfl1Fetch();
    let data = 'live';
    let bundle = '42';
    let mirrorVersion = data;
    const desktopFetch = async (url: string, options?: SourceFetchOptions) => {
      const bytes = url.endsWith('version.json')
        ? new TextEncoder().encode(
            JSON.stringify({ data_version: data, ab_version: bundle }),
          )
        : new Uint8Array(await (await source(url)).arrayBuffer());
      const validate = options!.validate!;
      // HTTP 200 with valid JSON of the wrong shape, or a non-table text file.
      expect(() => validate(new TextEncoder().encode('[]'), false)).toThrow();
      await validate(bytes, !url.endsWith('version.json'), mirrorVersion);
      return { bytes, status: 200, contentType: 'text/plain' };
    };
    const sync = () => syncGfl1LiveCatalog({ desktopFetch, force: true });
    expect((await sync()).addedEpisodes).toBe(2);
    const current = getUserCatalogSnapshot();
    expect(current.syncState.gfl1?.gfl1BundleVersion).toBe('42');

    data = mirrorVersion = 'earlier-hash';
    bundle = '41';
    await expect(sync()).rejects.toThrow(/older/);
    expect(getUserCatalogSnapshot()).toBe(current);

    data = 'later-hash';
    bundle = '43';
    await expect(sync()).rejects.toThrow(/mirror does not match/);
    expect(getUserCatalogSnapshot()).toBe(current);
  });

  it('restores only the removed GFL1 story on manual sync at the same version', async () => {
    const fetchImpl = gfl1Fetch();
    await syncGfl1LiveCatalog({ fetchImpl });
    const [kept, removed] = getUserCatalogSnapshot().episodes;
    await removeUserEpisodes([removed.id], { cleanupCache: false });

    const sync = (trigger: 'startup' | 'manual') =>
      runCatalogMetadataSync({ games: ['gfl1'], trigger, fetchImpl });
    expect((await sync('startup')).games.gfl1.skippedUnchanged).toBe(true);
    expect(getUserCatalogSnapshot().episodes).toEqual([kept]);
    expect((await sync('manual')).addedEpisodes).toBe(1);
    const { episodes, recipes } = getUserCatalogSnapshot();
    expect(episodes.map((e) => e.id)).toEqual([kept.id, removed.id]);
    expect(episodes[0]).toBe(kept);
    expect(recipes[removed.id]?.kind).toBe('gfl1-live');
  });

  it('syncs catalog and downloads/compiles a GFL1 chapter into Cache Storage', async () => {
    const fakeFetch = gfl1Fetch();
    const sync1 = await syncGfl1LiveCatalog({ fetchImpl: fakeFetch });
    expect(sync1.addedEpisodes).toBe(2);
    expect(sync1.skippedUnchanged).toBe(false);

    const sync2 = await syncGfl1LiveCatalog({ fetchImpl: fakeFetch });
    expect(sync2.skippedUnchanged).toBe(true);

    const episode = getUserCatalogSnapshot().episodes.find(
      (e) => e.id === 'gfl1--1-1-99999',
    );
    expect(episode).toBeDefined();

    const cache = createMemoryCache();
    const files = await downloadDynamicGfl1Chapter(
      episode!,
      cache,
      new AbortController().signal,
      undefined,
      { fetchImpl: fakeFetch },
    );

    expect(files).toContain(episode!.content!.url);
    const cachedRes = await cache.match(episode!.content!.url);
    expect(cachedRes).toBeDefined();
    const program = await cachedRes!.json();
    const decoded = decodeGfl1Story(program, episode!);
    expect(decoded.nodes.length).toBeGreaterThanOrEqual(2);
    expect(decoded.nodes[0].text.en).toContain('Welcome to Operation Cube');
  });

  it('rejects malformed CRI @UTF and AFS2 binaries cleanly', () => {
    expect(() => parseCriUtfTable(new Uint8Array(16))).toThrow(
      /Invalid CRI @UTF/,
    );
    expect(() => parseAfs2(new Uint8Array(16))).toThrow(/Invalid AFS2/);
    expect(() => extractAcbStreams(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});
