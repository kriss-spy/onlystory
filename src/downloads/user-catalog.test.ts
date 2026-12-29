import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSave, type Episode } from '../model';
import {
  getDynamicRecipe,
  getUserCatalogRevision,
  getUserCatalogSnapshot,
  hydrateUserCatalog,
  mergeEpisodesWithUserCatalog,
  removeUserCollection,
  removeUserEpisodes,
  resetUserCatalogForTests,
  setGameSyncState,
  updateEpisodeDiagnostics,
  upsertUserCatalog,
  USER_CATALOG_STORAGE_KEY,
} from './user-catalog';
import { downloadMatcher } from './episode-search';
import { catalogMode, catalogSource } from '../catalog-source';
import { groupStoryEvents, storyRows } from '../catalog';
import {
  episodeById,
  eventById,
  episodes as builtInEpisodes,
  recentLibrarySaves,
} from '../content';
import { eventArtwork } from '../covers';

function makeDynamicEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    id: 'pjsk-cn-event-999001',
    game: 'pjsk',
    story: 'Live Discovered Event',
    title: 'Chapter 1: New Dawn',
    description: '在线同步 · 第 1 话',
    category: 'Event',
    group: 'idol',
    order: 1,
    date: '2026-12-01',
    minutes: 5,
    availability: 'remote',
    capabilities: ['Live2D characters'],
    origin: 'game',
    acquisition: 'pjsk-live-v1',
    userDiscovered: true,
    dynamicSource: {
      kind: 'pjsk-live',
      discoveredAt: '2026-12-01T00:00:00.000Z',
      version: 'cn-events-999-1',
    },
    collectionId: 'pjsk-cn-event-999',
    textLocales: ['zh-CN'],
    entryNodeId: 'event_999_01:0',
    content: {
      url: '/private/pjsk/live/pjsk-cn-event-999001/text.json',
      count: 10,
      format: 'pjsk-text-v1',
    },
    renderer: {
      id: 'pjsk',
      payload: { url: '/private/pjsk/live/pjsk-cn-event-999001/program.json' },
    },
    assets: [
      '/private/pjsk/live/pjsk-cn-event-999001/text.json',
      '/private/pjsk/live/pjsk-cn-event-999001/program.json',
      '/private/pjsk/assets/shared-asset.png',
    ],
    nodes: [],
    ...overrides,
  };
}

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
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe('Dynamic User Catalog', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    await resetUserCatalogForTests();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await resetUserCatalogForTests();
    vi.unstubAllGlobals();
  });

  it('joins the three JP art event continuations when loading a split catalog', async () => {
    const groups = [
      10059005, 10059010, 10059020, 10059030, 10059035, 10059040, 10059050,
      10059060, 10059070, 10059080, 10059090, 10059095, 10059100, 10059105,
      10059110,
    ];
    const episodes = groups.map((group, index) =>
      makeDynamicEpisode({
        game: 'ba',
        id: 'ba-jp-' + group,
        collectionId: 'ba-jp-event-865',
        title:
          group % 10
            ? 'Episode ' + (index + 1)
            : '第' + (group % 1000) / 10 + '話',
        order: index + 1,
        description: '15 passages · Live catalog discovery',
        content: {
          format: 'ba-text-v1',
          count: 15,
          url: group + '/chapter.json',
          sceneUrl: group + '/scene.json',
        },
      }),
    );
    const recipes = Object.fromEntries(
      episodes.map(({ id, content }, index) => [
        id,
        {
          kind: 'ba-live',
          group: groups[index],
          contentUrl: content!.url,
          sceneUrl: content!.sceneUrl,
          cachedSource: {
            GroupId: groups[index],
            content: [
              {
                GroupId: groups[index],
                ScriptKr: groups[index] % 10 ? '#wait;1000' : '#title;',
                TextJp: episodes[index].title,
              },
            ],
          },
        },
      ]),
    );
    localStorage.setItem(
      USER_CATALOG_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        episodes,
        recipes,
        syncState: { ba: { discoveredCount: groups.length } },
      }),
    );
    const catalog = await hydrateUserCatalog();
    expect(catalog.episodes.map((e) => e.order)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    expect(catalog.syncState.ba?.discoveredCount).toBe(12);
    expect(catalog.episodes.map((e) => e.id)).toEqual(
      groups
        .filter((g) => ![10059035, 10059095, 10059105].includes(g))
        .map((g) => 'ba-jp-' + g),
    );
    for (const n of [3, 9, 10]) {
      const chapter = catalog.episodes[n];
      expect(chapter.content?.count).toBe(30);
      expect(chapter.description).toBe('30 passages · Live catalog discovery');
      expect(chapter.minutes).toBe(2);
      expect(chapter.assets).toEqual([
        chapter.content?.url,
        chapter.content?.sceneUrl,
      ]);
      const recipe = catalog.recipes[chapter.id];
      if (recipe.kind !== 'ba-live') throw Error('missing recipe');
      expect(recipe.cachedSource?.content.map((row) => row.GroupId)).toEqual([
        recipe.group,
        recipe.group,
      ]);
      expect(recipe.contentUrl).toBe(chapter.content?.url);
      expect(recipe.contentUrl).toContain('?through=');
      expect(
        catalog.recipes['ba-jp-' + chapter.content?.continuation?.group],
      ).toBeUndefined();
    }
  });

  it('isolates older Global BA discoveries from JP before their next import', async () => {
    const id = 'ba-gl-90000165';
    const contentUrl = '/private/ba-live/90000165/chapter.json';
    const sceneUrl = '/private/ba-live/90000165/scene.json';
    localStorage.setItem(
      USER_CATALOG_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        episodes: [
          makeDynamicEpisode({
            id,
            game: 'ba',
            acquisition: 'ba-live-v1',
            content: {
              format: 'ba-text-v1',
              count: 10,
              url: contentUrl,
              sceneUrl,
            },
            assets: [contentUrl, sceneUrl],
          }),
        ],
        recipes: {
          [id]: { kind: 'ba-local', region: 'gl', contentUrl, sceneUrl },
        },
      }),
    );
    const { episodes, recipes } = await hydrateUserCatalog();
    const [chapter, scene] = [
      '/private/ba-gl/90000165/chapter.json',
      '/private/ba-gl/90000165/scene.json',
    ];
    expect(episodes[0].content).toMatchObject({
      url: chapter,
      sceneUrl: scene,
    });
    expect(episodes[0].assets).toEqual([chapter, scene]);
    expect(recipes[id]).toMatchObject({ contentUrl: chapter, sceneUrl: scene });
  });

  it('refreshes download search when a sync replaces titles under the same ID', async () => {
    const story = makeDynamicEpisode({
      title: 'Café’s Opening',
      titleLocales: { ja: '夜明け' },
      titleAliases: ['First Light'],
      collectionAliases: ['Overture'],
    });
    await upsertUserCatalog({ episodes: [story] });
    const original = episodeById(story.id)!;
    const matches = downloadMatcher('ＯＶＥＲＴＵＲＥ × cafes — PJSK / 夜明け');
    expect(matches(original)).toBe(true);
    expect(downloadMatcher('project light sekai')(original)).toBe(true);
    expect(downloadMatcher('light missing')(original)).toBe(false);

    await upsertUserCatalog({
      episodes: [
        makeDynamicEpisode({ title: 'Sunset', titleLocales: { ja: '夕暮れ' } }),
      ],
    });
    const updated = episodeById(story.id)!;
    expect(matches(updated)).toBe(false);
    expect(downloadMatcher('夜明け')(updated)).toBe(false);
    expect(downloadMatcher('sunset 夕暮れ')(updated)).toBe(true);
  });

  it('persists, merges, deduplicates against built-in episodes, and integrates with catalog/search/covers', async () => {
    const builtInId = builtInEpisodes[0].id;
    const ep1 = makeDynamicEpisode();
    const epDuplicateBuiltIn = makeDynamicEpisode({
      id: builtInId,
      title: 'Should Not Override Built-In',
    });

    const mergedPure = mergeEpisodesWithUserCatalog(
      [builtInEpisodes[0]],
      [epDuplicateBuiltIn, ep1],
    );
    expect(mergedPure).toHaveLength(2);
    expect(mergedPure[0].title).toBe(builtInEpisodes[0].title);
    expect(mergedPure[1].id).toBe(ep1.id);
    expect(mergedPure[1].userDiscovered).toBe(true);

    const res = await upsertUserCatalog({
      episodes: [ep1, epDuplicateBuiltIn],
      builtInIds: new Set([builtInId]),
      covers: {
        'pjsk:pjsk-cn-event-999': {
          url: 'https://storage.sekai.best/sekai-cn-assets/event_story/event_999/screen_image/banner_event_story.png',
          position: 'center',
          width: 560,
          height: 234,
          kind: 'official-game-art',
        },
      },
      recipes: {
        [ep1.id]: {
          kind: 'pjsk-live',
          episodeId: ep1.id,
          region: 'cn',
          mediaRegion: 'jp',
          storyKind: 'event',
          collection: '999',
          bundle: 'event_999',
          scenarioId: 'event_999_01',
          scenarioUrl:
            'https://storage.sekai.best/sekai-cn-assets/event_story/event_999/scenario/event_999_01.asset',
          title: ep1.title,
          episodeNo: 1,
          programUrl: '/private/pjsk/live/pjsk-cn-event-999001/program.json',
          textUrl: '/private/pjsk/live/pjsk-cn-event-999001/text.json',
        },
      },
    });

    expect(res.added).toBe(1);
    expect(episodeById(ep1.id)?.title).toBe('Chapter 1: New Dawn');
    expect(episodeById(builtInId)?.title).toBe(builtInEpisodes[0].title);
    expect(getDynamicRecipe(ep1.id)?.kind).toBe('pjsk-live');

    // Verify catalogSource, groupStoryEvents, search, and eventArtwork
    const mode = catalogMode(new URLSearchParams());
    const pjskSource = catalogSource('pjsk', mode);
    expect(pjskSource.some((e) => e.id === ep1.id)).toBe(true);
    const events = groupStoryEvents(pjskSource);
    const event = events.find((ev) => ev.id === 'pjsk-cn-event-999');
    expect(event).toBeDefined();
    expect(eventById('pjsk', 'pjsk-cn-event-999')?.title).toBe(
      'Live Discovered Event',
    );
    expect(storyRows(event!, 'New Dawn').main).toHaveLength(1);
    expect(
      eventArtwork({ game: 'pjsk', id: 'pjsk-cn-event-999' })?.url,
    ).toContain('banner_event_story.png');

    // Persisted to localStorage fallback and survives hydration
    expect(localStorage.getItem(USER_CATALOG_STORAGE_KEY)).toBeTruthy();
    await updateEpisodeDiagnostics(ep1.id, [
      { code: 'missing-voice', detail: 'Optional voice missing' },
    ]);
    expect(
      getUserCatalogSnapshot().episodes[0].dynamicSource?.diagnostics,
    ).toHaveLength(1);
    await setGameSyncState('pjsk', {
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
      version: 'cn-events-999-1',
      discoveredCount: 1,
    });
    const hydrated = await hydrateUserCatalog();
    expect(hydrated.syncState.pjsk?.version).toBe('cn-events-999-1');
  });

  it('skips catalog revisions and writes for equivalent diagnostics', async () => {
    const episode = makeDynamicEpisode();
    const { snapshot } = await upsertUserCatalog({ episodes: [episode] });
    const revision = getUserCatalogRevision();
    const write = vi.spyOn(localStorage, 'setItem');

    await updateEpisodeDiagnostics(episode.id, []);
    expect(getUserCatalogSnapshot()).toBe(snapshot);
    expect(getUserCatalogRevision()).toBe(revision);
    expect(write).not.toHaveBeenCalled();

    await updateEpisodeDiagnostics(episode.id, [
      { code: 'missing-voice', row: 0, detail: 'Optional voice missing' },
    ]);
    const warned = getUserCatalogSnapshot();
    await updateEpisodeDiagnostics(episode.id, [
      { detail: 'Optional voice missing', code: 'missing-voice', row: 0 },
    ]);
    expect(getUserCatalogSnapshot()).toBe(warned);
    expect(getUserCatalogRevision()).toBe(revision + 1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('persists warning changes and removal without changing discovery metadata', async () => {
    const episode = makeDynamicEpisode();
    await upsertUserCatalog({ episodes: [episode] });
    const warning = { code: 'missing-voice', detail: 'Missing audio' };
    const other = { ...warning, code: 'missing-bgm' };
    for (const diagnostics of [
      [warning],
      [{ ...warning, row: 0 }],
      [{ ...warning, row: 0, detail: 'Missing voice' }],
      [{ ...warning, row: 0, detail: 'Missing voice', code: 'missing-file' }],
      [warning, other],
      [other, warning],
      [],
    ]) {
      const revision = getUserCatalogRevision();
      await updateEpisodeDiagnostics(episode.id, diagnostics);
      expect(getUserCatalogRevision()).toBe(revision + 1);
      const stored = JSON.parse(
        localStorage.getItem(USER_CATALOG_STORAGE_KEY)!,
      );
      expect(stored.episodes[0].dynamicSource).toEqual({
        ...episode.dynamicSource,
        diagnostics: diagnostics.length ? diagnostics : undefined,
      });
    }
  });

  it.each(['ba', 'pjsk'] as const)(
    'initializes missing %s metadata even without warnings',
    async (game) => {
      const episode = makeDynamicEpisode({ game, dynamicSource: undefined });
      await upsertUserCatalog({ episodes: [episode] });
      await updateEpisodeDiagnostics(episode.id, []);
      const source = getUserCatalogSnapshot().episodes[0].dynamicSource!;
      expect(source.kind).toBe(`${game}-live`);
      expect(new Date(source.discoveredAt).toISOString()).toBe(
        source.discoveredAt,
      );
    },
  );

  it('removes discovered episodes/collections and cleans up unshared cached media while preserving kept assets', async () => {
    const cacheMap = new Map<string, Response>();
    vi.stubGlobal('caches', {
      open: async () => ({
        put: async (k: string, v: Response) => {
          cacheMap.set(k, v);
        },
        match: async (k: string) => cacheMap.get(k),
        delete: async (k: string) => cacheMap.delete(k),
      }),
    });

    const ep1 = makeDynamicEpisode();
    const ep2 = makeDynamicEpisode({
      id: 'pjsk-cn-event-999002',
      order: 2,
      title: 'Chapter 2',
      content: {
        url: '/private/pjsk/live/pjsk-cn-event-999002/text.json',
        count: 5,
        format: 'pjsk-text-v1',
      },
      renderer: {
        id: 'pjsk',
        payload: {
          url: '/private/pjsk/live/pjsk-cn-event-999002/program.json',
        },
      },
      assets: [
        '/private/pjsk/live/pjsk-cn-event-999002/text.json',
        '/private/pjsk/live/pjsk-cn-event-999002/program.json',
        '/private/pjsk/assets/shared-asset.png',
      ],
    });

    await upsertUserCatalog({
      episodes: [ep1, ep2],
      covers: {
        'pjsk:pjsk-cn-event-999': {
          url: 'https://storage.sekai.best/cover.png',
          position: 'center',
          width: 560,
          height: 234,
        },
      },
    });

    for (const url of [
      ...ep1.assets,
      ...ep2.assets,
      '/private/pjsk/assets/external-keep.png',
    ]) {
      cacheMap.set(url, new Response('ok'));
    }

    // Remove ep1 only -> shared-asset.png is still used by ep2 so it must stay!
    const r1 = await removeUserEpisodes([ep1.id]);
    expect(r1.removedIds).toEqual([ep1.id]);
    expect(
      cacheMap.has('/private/pjsk/live/pjsk-cn-event-999001/text.json'),
    ).toBe(false);
    expect(cacheMap.has('/private/pjsk/assets/shared-asset.png')).toBe(true);
    expect(
      eventArtwork({ game: 'pjsk', id: 'pjsk-cn-event-999' }),
    ).toBeDefined();

    // Remove rest of collection with explicit keepUrls -> cover removed, shared-asset cleaned, external kept
    const r2 = await removeUserCollection('pjsk', 'pjsk-cn-event-999', {
      keepUrls: new Set(['/private/pjsk/assets/external-keep.png']),
    });
    expect(r2.removedIds).toEqual([ep2.id]);
    expect(cacheMap.has('/private/pjsk/assets/shared-asset.png')).toBe(false);
    expect(cacheMap.has('/private/pjsk/assets/external-keep.png')).toBe(true);
    expect(
      eventArtwork({ game: 'pjsk', id: 'pjsk-cn-event-999' }),
    ).toBeUndefined();
    expect(getUserCatalogSnapshot().episodes).toHaveLength(0);
  });

  it('skips unchanged diagnostics writes and avoids rewriting BA source partitions on metadata updates', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    const keys = () => put.mock.calls.map(([, key]) => key);

    const baEpisode = makeDynamicEpisode({
      id: 'ba-jp-11010',
      game: 'ba',
      acquisition: 'ba-live-v1',
      dynamicSource: {
        kind: 'ba-live',
        discoveredAt: '2026-12-01T00:00:00.000Z',
        version: '1.76',
      },
    });

    await upsertUserCatalog({
      episodes: [baEpisode],
      recipes: {
        [baEpisode.id]: {
          kind: 'ba-live',
          episodeId: baEpisode.id,
          group: 11010,
          region: 'jp',
          contentUrl: '/private/ba-live/11010/chapter.json',
          sceneUrl: '/private/ba-live/11010/scene.json',
          cachedSource: { GroupId: 11010, content: [{ TextJp: 'Hello' }] },
        },
      },
    });
    expect(keys()).toEqual([['ba-source', 0], 'snapshot']);
    put.mockClear();
    const remove = vi.spyOn(IDBObjectStore.prototype, 'delete');

    await updateEpisodeDiagnostics(baEpisode.id, []);
    expect(put).not.toHaveBeenCalled();

    const warning = { code: 'missing-sound', detail: 'SE missing' };
    await updateEpisodeDiagnostics(baEpisode.id, [warning]);
    expect(keys()).toEqual(['snapshot']);
    await updateEpisodeDiagnostics(baEpisode.id, [{ ...warning }]);
    expect(keys()).toEqual(['snapshot']);

    await setGameSyncState('ba', {
      lastSyncedAt: '2026-12-02T00:00:00.000Z',
      version: '1.76',
      discoveredCount: 1,
    });
    expect(keys()).toEqual(['snapshot', 'snapshot']);

    const other = makeDynamicEpisode();
    await upsertUserCatalog({ episodes: [other] });
    await removeUserEpisodes([other.id], { cleanupCache: false });
    expect(keys()).toEqual(Array(4).fill('snapshot'));
    expect(remove).not.toHaveBeenCalled();

    // Hydrate a fresh module without a local fallback to verify the stored batches.
    localStorage.clear();
    vi.resetModules();
    const fresh = await import('./user-catalog');
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const header = await fresh.hydrateUserCatalog('metadata');
    expect(get.mock.calls).toEqual([['snapshot']]);
    expect(header.episodes[0].id).toBe(baEpisode.id);
    expect(fresh.getDynamicRecipe(baEpisode.id)).toMatchObject({
      cachedSource: undefined,
    });
    await fresh.setGameSyncState('pjsk', {
      lastSyncedAt: '2026-12-03',
      discoveredCount: 0,
    });
    expect(get.mock.calls).toContainEqual([['ba-source', 0]]);
    const restored = await fresh.hydrateUserCatalog();
    expect(restored.recipes[baEpisode.id]).toMatchObject({
      cachedSource: { GroupId: 11010, content: [{ TextJp: 'Hello' }] },
    });
    expect(restored.episodes).toHaveLength(1);
    expect(restored.episodes[0].dynamicSource?.diagnostics).toEqual([warning]);
    expect(restored.syncState.ba?.version).toBe('1.76');
  });

  it('preserves newer discoveries when a stale tab edits metadata with IndexedDB disabled', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const first = makeDynamicEpisode();
    await upsertUserCatalog({ episodes: [first] });
    vi.resetModules();
    const newer = await import('./user-catalog');
    const second = makeDynamicEpisode({ id: 'another-chapter' });
    await newer.upsertUserCatalog({ episodes: [second] });
    const warning = { code: 'missing-voice', detail: 'Audio missing' };
    await updateEpisodeDiagnostics(first.id, [warning]);
    await setGameSyncState('pjsk', {
      lastSyncedAt: '2026-12-02',
      discoveredCount: 1,
    });
    const stored = JSON.parse(localStorage.getItem(USER_CATALOG_STORAGE_KEY)!);
    expect(stored.episodes).toMatchObject([
      { id: first.id, dynamicSource: { diagnostics: [warning] } },
      { id: second.id },
    ]);
    expect(stored.syncState.pjsk.discoveredCount).toBe(1);
  });

  it('keeps the three newest available saves in stable order after many unavailable stories', async () => {
    const timestamps: Record<string, number> = {
      oldest: 1,
      first: 2,
      second: 2,
      third: 2,
      newest: 3,
    };
    const available = Object.keys(timestamps).map((id) =>
      makeDynamicEpisode({ id }),
    );
    const unavailable = Array.from({ length: 1000 }, (_, i) =>
      makeDynamicEpisode({ id: `offline-${i}` }),
    );
    await upsertUserCatalog({ episodes: [...available, ...unavailable] });
    const saves = Object.fromEntries(
      [...available, ...unavailable].map((episode) => [
        episode.id,
        {
          ...startSave(episode),
          updatedAt: new Date(timestamps[episode.id] ?? 4).toISOString(),
          completed: episode.id === 'first',
        },
      ]),
    );
    expect(
      recentLibrarySaves(saves, available).map(({ save }) => save),
    ).toEqual([saves.newest, saves.first, saves.second]);
  });

  it('checks listed saves against the current catalog after discovery and updates', async () => {
    const episode = makeDynamicEpisode();
    const saves = { [episode.id]: startSave(episode) };
    const recent = () => recentLibrarySaves(saves, [episode]);
    expect(recent()).toEqual([]);
    await upsertUserCatalog({ episodes: [{ ...episode, title: 'Revised' }] });
    expect(recent()).toMatchObject([{ episode: { title: 'Revised' } }]);
    await upsertUserCatalog({ episodes: [{ ...episode, preview: true }] });
    expect(recent()).toEqual([]);
    await upsertUserCatalog({ episodes: [{ ...episode, origin: undefined }] });
    expect(recent()).toEqual([]);
  });
});

describe('Discovered catalog cache cleanup', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    await resetUserCatalogForTests();
  });

  afterEach(async () => {
    await resetUserCatalogForTests();
    vi.unstubAllGlobals();
  });

  it('avoids enumeration for a small removal even if many assets are kept', async () => {
    const keys = vi.fn(async () => []);
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { open: async () => ({ keys, delete: remove }) });
    const kept = Array.from({ length: 300 }, (_, i) => '/kept/' + i);
    const ep = makeDynamicEpisode({
      assets: [...kept, '/delete'],
      content: undefined,
      renderer: undefined,
    });
    await upsertUserCatalog({ episodes: [ep] });
    const result = await removeUserEpisodes([ep.id], {
      keepUrls: new Set(kept),
    });
    expect(keys).not.toHaveBeenCalled();
    expect(remove.mock.calls).toEqual([['/delete']]);
    expect(result.deletedCacheEntries).toBe(1);
  });

  it('skips all deletion misses on an empty cache', async () => {
    const keys = vi.fn(async () => []);
    const remove = vi.fn();
    vi.stubGlobal('caches', { open: async () => ({ keys, delete: remove }) });
    const ep = makeDynamicEpisode({
      assets: Array.from({ length: 300 }, (_, i) => '/missing/' + i),
    });
    await upsertUserCatalog({ episodes: [ep] });
    expect(await removeUserEpisodes([ep.id])).toEqual({
      removedIds: [ep.id],
      deletedCacheEntries: 0,
    });
    expect(keys).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes the catalog entry even when cache storage is denied', async () => {
    vi.stubGlobal('caches', {
      open: async () => {
        throw new DOMException('Storage disabled', 'SecurityError');
      },
    });
    const ep = makeDynamicEpisode();
    await upsertUserCatalog({ episodes: [ep] });
    expect(await removeUserEpisodes([ep.id])).toEqual({
      removedIds: [ep.id],
      deletedCacheEntries: 0,
    });
    expect(getUserCatalogSnapshot().episodes).toEqual([]);
  });

  it.each(['enumeration', 'normalization'])(
    'preserves best-effort deletes after %s fails',
    async (failure) => {
      const keys = vi.fn(async () => {
        if (failure === 'enumeration') throw new Error('Storage unavailable');
        // Node cannot construct a Request for the relative candidates.
        return [new Request('https://example.org/unrelated')];
      });
      const remove = vi.fn(async (url: string) => {
        if (url === '/error') throw new Error('Cache closed');
        return url === '/hit';
      });
      vi.stubGlobal('caches', { open: async () => ({ keys, delete: remove }) });
      const ep = makeDynamicEpisode({
        assets: [
          '/kept',
          '/hit',
          '/miss',
          '/error',
          ...Array.from({ length: 300 }, (_, i) => '/missing/' + i),
        ],
      });
      await upsertUserCatalog({ episodes: [ep] });
      const result = await removeUserEpisodes([ep.id], {
        keepUrls: new Set(['/kept']),
      });
      expect(keys).toHaveBeenCalledTimes(1);
      expect(remove.mock.calls).toEqual([['/hit'], ['/miss'], ['/error']]);
      expect(result).toEqual({ removedIds: [ep.id], deletedCacheEntries: 1 });
      expect(getUserCatalogSnapshot().episodes).toEqual([]);
    },
  );
});
