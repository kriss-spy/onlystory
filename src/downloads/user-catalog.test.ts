import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Episode } from '../model';
import {
  getDynamicRecipe,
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
import { catalogMode, catalogSource } from '../catalog-source';
import { groupStoryEvents, storyRows } from '../catalog';
import {
  episodeById,
  eventById,
  episodes as builtInEpisodes,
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
    await resetUserCatalogForTests();
    vi.unstubAllGlobals();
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
    const storeRecords = new Map<string, unknown>();
    let baSourcePuts = 0;
    let snapshotPuts = 0;
    const keyStr = (k: unknown) => JSON.stringify(k);

    vi.stubGlobal('IDBKeyRange', {
      bound: (lower: unknown, upper: unknown) => ({ lower, upper }),
    });
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req: Record<string, any> = {};
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            close: () => {},
            transaction: () => {
              const tx: Record<string, any> = {};
              const store = {
                get: (key: unknown) => {
                  const getReq: Record<string, any> = {};
                  queueMicrotask(() => {
                    getReq.result = storeRecords.get(keyStr(key));
                    getReq.onsuccess?.();
                  });
                  return getReq;
                },
                put: (value: unknown, key: unknown) => {
                  if (Array.isArray(key) && key[0] === 'ba-source')
                    baSourcePuts++;
                  else snapshotPuts++;
                  storeRecords.set(keyStr(key), structuredClone(value));
                },
                delete: () => {
                  for (const k of [...storeRecords.keys()]) {
                    if (k.startsWith('["ba-source"')) storeRecords.delete(k);
                  }
                },
              };
              queueMicrotask(() => {
                queueMicrotask(() => tx.oncomplete?.());
              });
              return {
                objectStore: () => store,
                abort: () => {},
                set oncomplete(fn: () => void) {
                  tx.oncomplete = fn;
                },
                set onerror(fn: () => void) {
                  tx.onerror = fn;
                },
                set onabort(fn: () => void) {
                  tx.onabort = fn;
                },
              };
            },
          };
          req.onsuccess?.();
        });
        return req;
      },
      deleteDatabase: () => {
        storeRecords.clear();
        const req: Record<string, any> = {};
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    });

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
    expect(baSourcePuts).toBe(1);
    expect(snapshotPuts).toBe(1);

    // No-op diagnostics update (already empty) performs zero writes.
    await updateEpisodeDiagnostics(baEpisode.id, []);
    expect(baSourcePuts).toBe(1);
    expect(snapshotPuts).toBe(1);

    // Actual diagnostics update writes snapshot metadata only, leaving ba-source untouched.
    await updateEpisodeDiagnostics(baEpisode.id, [
      { code: 'missing-sound', detail: 'SE missing' },
    ]);
    expect(baSourcePuts).toBe(1);
    expect(snapshotPuts).toBe(2);

    // Repeating identical diagnostics is also a no-op.
    await updateEpisodeDiagnostics(baEpisode.id, [
      { code: 'missing-sound', detail: 'SE missing' },
    ]);
    expect(baSourcePuts).toBe(1);
    expect(snapshotPuts).toBe(2);

    // Sync state update leaves ba-source partitions untouched.
    await setGameSyncState('ba', {
      lastSyncedAt: '2026-12-02T00:00:00.000Z',
      version: '1.76',
      discoveredCount: 1,
    });
    expect(baSourcePuts).toBe(1);
    expect(snapshotPuts).toBe(3);

    // Verify ba-source rows are still intact in IndexedDB on fresh hydration.
    const saved = storeRecords.get(keyStr(['ba-source', 0])) as [
      string,
      { GroupId: number; content: unknown[] },
    ][];
    expect(saved).toHaveLength(1);
    expect(saved[0][0]).toBe(baEpisode.id);
    expect(saved[0][1].GroupId).toBe(11010);
  });
});
