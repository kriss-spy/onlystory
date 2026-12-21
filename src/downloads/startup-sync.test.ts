import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelCatalogSync,
  catalogSyncSummary,
  getCatalogSyncSnapshot,
  resetCatalogSyncForTests,
  runCatalogMetadataSync,
  scheduleStartupMetadataSync,
  subscribeCatalogSync,
  type CatalogSyncSnapshot,
} from './startup-sync';
import {
  getUserCatalogSnapshot,
  resetUserCatalogForTests,
  setGameSyncState,
  upsertUserCatalog,
} from './user-catalog';
import { resetBaConfigForTests } from './ba-config';
import { allEpisodes } from '../content';
import { translate } from '../i18n';
import { matchesSearch } from '../search';
import type { Episode } from '../model';
import type { BaCatalogVersionCheck } from './ba-live';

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

function makeCachedEpisode(id: string): Episode {
  return {
    id,
    game: 'pjsk',
    story: 'Previously Cached Event',
    title: 'Cached Chapter 1',
    description: '在线同步 · 第 1 话',
    category: 'Event',
    order: 1,
    date: '2026-10-01',
    minutes: 5,
    availability: 'remote',
    capabilities: ['Live2D characters'],
    origin: 'game',
    acquisition: 'pjsk-live-v1',
    userDiscovered: true,
    collectionId: 'pjsk-cn-event-900',
    textLocales: ['zh-CN'],
    entryNodeId: 'event_900_01:0',
    assets: [],
    nodes: [],
  };
}

function makePjskFetchRoutes(
  eventId: number,
  eventName: string,
  title: string,
) {
  const routes: Record<string, () => Response> = {
    'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/events.json':
      () =>
        new Response(
          JSON.stringify([
            {
              id: eventId,
              name: eventName,
              assetbundleName: `event_${eventId}`,
              startAt: Date.UTC(2026, 11, 1, 7, 0, 0),
              unit: 'idol',
            },
          ]),
        ),
    'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/eventStories.json':
      () =>
        new Response(
          JSON.stringify([
            {
              id: eventId,
              eventId,
              assetbundleName: `event_${eventId}`,
              eventStoryEpisodes: [
                {
                  id: eventId * 100 + 1,
                  episodeNo: 1,
                  title,
                  scenarioId: `event_${eventId}_01`,
                },
              ],
            },
          ]),
        ),
    'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/unitStories.json':
      () => new Response(JSON.stringify([])),
    'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/eventStoryUnits.json':
      () =>
        new Response(
          JSON.stringify([
            {
              eventStoryId: eventId,
              unit: 'idol',
              eventStoryUnitRelation: 'main',
            },
          ]),
        ),
  };
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const handler = routes[url];
    if (!handler) return new Response('Not Found', { status: 404 });
    return handler();
  }) as unknown as typeof fetch;
}

const noopGfl1 = async () => ({
  version: 'gfl1-us-0',
  addedEpisodes: 0,
  addedEvents: 0,
  skippedUnchanged: true,
});

describe('Startup metadata sync coordinator', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    resetBaConfigForTests();
    await resetUserCatalogForTests();
    resetCatalogSyncForTests();
  });

  afterEach(async () => {
    vi.useRealTimers();
    resetCatalogSyncForTests();
    resetBaConfigForTests();
    await resetUserCatalogForTests();
    vi.unstubAllGlobals();
  });

  it('schedules startup sync non-blockingly when enabled and skips when disabled', async () => {
    vi.useFakeTimers();
    const syncPjsk = vi.fn(async () => ({
      discoveredEpisodes: 0,
      discoveredEvents: 0,
      totalUserEpisodes: 0,
      version: 'cn-events-1',
      syncedAt: '2026-12-07T00:00:00.000Z',
    }));

    // Disabled -> never runs
    const cancelDisabled = scheduleStartupMetadataSync({
      enabled: false,
      delayMs: 10,
      runOptions: { syncPjsk, isDesktop: () => false, isOnline: () => true },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(syncPjsk).not.toHaveBeenCalled();
    cancelDisabled();

    // Enabled -> returns synchronously without running immediately, then runs after defer
    let completed: CatalogSyncSnapshot | null = null;
    const cancelEnabled = scheduleStartupMetadataSync({
      enabled: true,
      delayMs: 50,
      runOptions: {
        syncPjsk,
        syncGfl1: noopGfl1,
        isDesktop: () => false,
        isOnline: () => true,
        isBrowserTest: () => false,
      },
      onComplete: (snap) => {
        completed = snap;
      },
    });
    expect(syncPjsk).not.toHaveBeenCalled();
    expect(getCatalogSyncSnapshot().status).toBe('idle');

    await vi.advanceTimersByTimeAsync(60);
    expect(syncPjsk).toHaveBeenCalledTimes(1);
    expect(completed).not.toBeNull();
    expect(completed!.status).toBe('up-to-date');
    expect(completed!.trigger).toBe('startup');
    cancelEnabled();
  });

  it('skips unsolicited startup sync in browser-test mode while allowing manual checks', async () => {
    const syncPjsk = vi.fn(async () => ({
      discoveredEpisodes: 0,
      discoveredEvents: 0,
      totalUserEpisodes: 0,
      version: 'cn-events-1',
      syncedAt: '2026-12-07T00:00:00.000Z',
    }));

    const startupRes = await runCatalogMetadataSync({
      trigger: 'startup',
      syncPjsk,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
      isBrowserTest: () => true,
    });
    expect(startupRes.status).toBe('idle');
    expect(syncPjsk).not.toHaveBeenCalled();

    const manualRes = await runCatalogMetadataSync({
      trigger: 'manual',
      syncPjsk,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
      isBrowserTest: () => true,
    });
    expect(manualRes.status).toBe('up-to-date');
    expect(syncPjsk).toHaveBeenCalledTimes(1);
  });

  it('detects offline state with zero fetches and isolates per-game errors without corrupting cached entries', async () => {
    const cached = makeCachedEpisode('pjsk-cn-event-90001');
    await upsertUserCatalog({ episodes: [cached] });

    const fetchSpy = vi.fn();
    vi.stubGlobal('navigator', { onLine: false });

    const offlineSnap = await runCatalogMetadataSync({
      trigger: 'startup',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      isDesktop: () => true,
      isBrowserTest: () => false,
    });
    expect(offlineSnap.status).toBe('offline');
    expect(offlineSnap.games.pjsk.status).toBe('offline');
    expect(offlineSnap.games.ba.status).toBe('offline');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getUserCatalogSnapshot().episodes.map((e) => e.id)).toEqual([
      cached.id,
    ]);

    // Now online: PJSK throws 503 while BA succeeds cleanly as up-to-date
    vi.stubGlobal('navigator', { onLine: true });
    const checkBaVersion = vi.fn(async (): Promise<BaCatalogVersionCheck> => ({
      upToDate: true,
      currentVersion: 'r96_stable',
      latestVersion: 'r96_stable',
      resourceBaseUrl: 'https://prod-clientpatch.bluearchiveyostar.com/r96',
      tableCatalogUrl:
        'https://prod-clientpatch.bluearchiveyostar.com/r96/TableBundles/TableCatalog.json',
      mediaCatalogUrl:
        'https://prod-clientpatch.bluearchiveyostar.com/r96/MediaResources/Catalog/MediaCatalog.json',
      bundleCatalogUrl:
        'https://prod-clientpatch.bluearchiveyostar.com/r96/Android/bundleDownloadInfo.json',
    }));
    const syncBa = vi.fn();

    const errorIsolated = await runCatalogMetadataSync({
      trigger: 'manual',
      syncPjsk: async () => {
        throw new Error('PJSK master request failed (503)');
      },
      checkBaVersion,
      syncBa,
      syncGfl1: noopGfl1,
      isDesktop: () => true,
    });
    expect(errorIsolated.status).toBe('error');
    expect(errorIsolated.games.pjsk.status).toBe('error');
    expect(errorIsolated.games.pjsk.error).toContain('503');
    expect(errorIsolated.games.ba.status).toBe('up-to-date');
    expect(errorIsolated.games.ba.skippedUnchanged).toBe(true);
    expect(syncBa).not.toHaveBeenCalled();
    // Cached episode must remain intact
    expect(getUserCatalogSnapshot().episodes.map((e) => e.id)).toEqual([
      cached.id,
    ]);
  });

  it('merges newly discovered PJSK stories reactively into allEpisodes() and matchesSearch', async () => {
    const fetchMock = makePjskFetchRoutes(
      988,
      'Midnight Starlight Festival',
      'Opening Overture',
    );
    const snapshots: CatalogSyncSnapshot['status'][] = [];
    const unsubscribe = subscribeCatalogSync(() => {
      snapshots.push(getCatalogSyncSnapshot().status);
    });

    const result = await runCatalogMetadataSync({
      trigger: 'startup',
      fetchImpl: fetchMock,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
      isBrowserTest: () => false,
    });
    unsubscribe();

    expect(snapshots).toContain('syncing');
    expect(result.status).toBe('updated');
    expect(result.addedEpisodes).toBe(1);
    expect(result.addedEvents).toBe(1);
    expect(result.games.pjsk.status).toBe('updated');
    expect(result.games.ba.status).toBe('skipped');

    const discovered = allEpisodes().find(
      (ep) => ep.id === 'pjsk-cn-event-98801',
    );
    expect(discovered).toBeDefined();
    expect(discovered?.story).toBe('Midnight Starlight Festival');
    expect(
      matchesSearch('Starlight Overture', [
        discovered?.story,
        discovered?.title,
      ]),
    ).toBe(true);
  });

  it('handles BA Desktop version check fast-skip, version-advance full sync, force refresh, and Web clean skip', async () => {
    await setGameSyncState('ba', {
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
      version: 'r96_v1',
      discoveredCount: 0,
    });

    const makeVersionCheck = (
      latestVersion: string,
      upToDate: boolean,
    ): BaCatalogVersionCheck => ({
      upToDate,
      currentVersion: 'r96_v1',
      latestVersion,
      resourceBaseUrl: `https://prod-clientpatch.bluearchiveyostar.com/${latestVersion}`,
      tableCatalogUrl: `https://prod-clientpatch.bluearchiveyostar.com/${latestVersion}/TableBundles/TableCatalog.json`,
      mediaCatalogUrl: `https://prod-clientpatch.bluearchiveyostar.com/${latestVersion}/MediaResources/Catalog/MediaCatalog.json`,
      bundleCatalogUrl: `https://prod-clientpatch.bluearchiveyostar.com/${latestVersion}/Android/bundleDownloadInfo.json`,
    });

    const noopPjsk = vi.fn(async () => ({
      discoveredEpisodes: 0,
      discoveredEvents: 0,
      totalUserEpisodes: 0,
      version: 'cn-0',
      syncedAt: '2026-12-07T00:00:00.000Z',
    }));

    // 1. Desktop with unchanged version -> fast version check only, skips syncBa / ExcelDB
    const checkUnchanged = vi.fn(async () => makeVersionCheck('r96_v1', true));
    const syncBaSpy = vi.fn(async () => ({
      skipped: false,
      upToDate: false,
      version: 'r96_v2',
      discoveredEpisodes: 3,
      discoveredEvents: 1,
      totalUserEpisodes: 3,
      syncedAt: '2026-12-07T01:00:00.000Z',
    }));

    const unchangedSnap = await runCatalogMetadataSync({
      trigger: 'startup',
      syncPjsk: noopPjsk,
      checkBaVersion: checkUnchanged,
      syncBa: syncBaSpy,
      syncGfl1: noopGfl1,
      isDesktop: () => true,
      isOnline: () => true,
      isBrowserTest: () => false,
    });
    expect(checkUnchanged).toHaveBeenCalledTimes(1);
    expect(syncBaSpy).not.toHaveBeenCalled();
    expect(unchangedSnap.status).toBe('up-to-date');
    expect(unchangedSnap.games.ba.skippedUnchanged).toBe(true);
    expect(unchangedSnap.games.ba.version).toBe('r96_v1');

    // 2. Desktop with force: true -> runs syncBa even when version check reports upToDate
    const forcedSnap = await runCatalogMetadataSync({
      trigger: 'manual',
      force: true,
      games: ['ba'],
      checkBaVersion: checkUnchanged,
      syncBa: syncBaSpy,
      isDesktop: () => true,
      isOnline: () => true,
    });
    expect(syncBaSpy).toHaveBeenCalledTimes(1);
    expect(syncBaSpy).toHaveBeenCalledWith(
      expect.objectContaining({ force: true }),
    );
    expect(forcedSnap.status).toBe('updated');
    expect(forcedSnap.addedEpisodes).toBe(3);

    // 3. Desktop when version advances -> calls syncBa with pre-fetched versionCheck
    syncBaSpy.mockClear();
    const checkAdvanced = vi.fn(async () => makeVersionCheck('r96_v2', false));
    const advancedSnap = await runCatalogMetadataSync({
      trigger: 'startup',
      games: ['ba'],
      checkBaVersion: checkAdvanced,
      syncBa: syncBaSpy,
      isDesktop: () => true,
      isOnline: () => true,
      isBrowserTest: () => false,
    });
    expect(checkAdvanced).toHaveBeenCalledTimes(1);
    expect(syncBaSpy).toHaveBeenCalledTimes(1);
    expect(advancedSnap.status).toBe('updated');
    expect(advancedSnap.games.ba.version).toBe('r96_v2');
    expect(advancedSnap.games.ba.addedEpisodes).toBe(3);

    // 4. Web (no window.onlystoryDesktop) -> skips BA cleanly without error or network call
    checkAdvanced.mockClear();
    syncBaSpy.mockClear();
    const webSnap = await runCatalogMetadataSync({
      trigger: 'startup',
      syncPjsk: noopPjsk,
      checkBaVersion: checkAdvanced,
      syncBa: syncBaSpy,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
      isBrowserTest: () => false,
    });
    expect(checkAdvanced).not.toHaveBeenCalled();
    expect(syncBaSpy).not.toHaveBeenCalled();
    expect(webSnap.status).toBe('up-to-date');
    expect(webSnap.games.ba.status).toBe('skipped');
    expect(webSnap.games.ba.error).toBeUndefined();
  });

  it('keeps successful additions and named failures together and scopes retries to the selected game', async () => {
    const mixed = await runCatalogMetadataSync({
      isDesktop: () => true,
      syncPjsk: async () => ({
        discoveredEpisodes: 3,
        discoveredEvents: 1,
        totalUserEpisodes: 3,
        version: 'cn-1',
        syncedAt: new Date().toISOString(),
      }),
      checkBaVersion: async () => {
        throw Error('server unavailable');
      },
      syncGfl1: async () => {
        throw Error('request failed');
      },
    });
    expect(mixed.status).toBe('error');
    expect(mixed.addedEpisodes).toBe(3);
    const summary = catalogSyncSummary(mixed, (message, params) =>
      translate('en', message, params),
    );
    expect(summary).toContain('Project SEKAI added 3 stories');
    expect(summary).toContain('Blue Archive sync failed');
    expect(summary).toContain("Girls' Frontline 1 sync failed");
    const retry = await runCatalogMetadataSync({
      games: ['gfl1'],
      syncGfl1: noopGfl1,
    });
    expect(retry.status).toBe('up-to-date');
    expect(retry.games.ba.error).toBe('server unavailable');
    expect(
      catalogSyncSummary(retry, (message, params) =>
        translate('en', message, params),
      ),
    ).toBe("Girls' Frontline 1 unchanged");
  });

  it.each(['JP snapshot 1.73.459696', 'Global snapshot 1.93'])(
    'does not report %s as a current live version',
    async (version) => {
      const options = {
        games: ['ba'] as ['ba'],
        isDesktop: () => true,
        checkBaVersion: async () => ({
          upToDate: true,
          currentVersion: version,
          latestVersion: version,
          resourceBaseUrl: '',
          tableCatalogUrl: '',
          mediaCatalogUrl: '',
          bundleCatalogUrl: '',
        }),
        syncBa: async () => ({
          skipped: false,
          upToDate: false,
          version,
          discoveredEpisodes: 1,
          discoveredEvents: 1,
          totalUserEpisodes: 1,
          syncedAt: new Date().toISOString(),
        }),
      };
      for (const force of [false, true]) {
        const result = await runCatalogMetadataSync({ ...options, force });
        expect(result.status).toBe('snapshot');
        expect(result.games.ba.status).toBe('snapshot');
        expect(result.addedEpisodes).toBe(force ? 1 : 0);
        const summary = catalogSyncSummary(result, (message, params) =>
          translate('en', message, params),
        );
        expect(summary).toContain(version);
        expect(summary).toContain('live version unavailable');
        expect(summary).not.toContain('up to date');
        if (force) expect(summary).toContain('added 1 story');
      }
    },
  );

  it('coalesces concurrent sync triggers into a single flight and supports safe cancellation', async () => {
    let resolvePjsk!: (val: {
      discoveredEpisodes: number;
      discoveredEvents: number;
      totalUserEpisodes: number;
      version: string;
      syncedAt: string;
    }) => void;
    const syncPjsk = vi.fn(
      () =>
        new Promise<{
          discoveredEpisodes: number;
          discoveredEvents: number;
          totalUserEpisodes: number;
          version: string;
          syncedAt: string;
        }>((resolve) => {
          resolvePjsk = resolve;
        }),
    );

    const run1 = runCatalogMetadataSync({
      trigger: 'startup',
      syncPjsk,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
      isBrowserTest: () => false,
    });
    const run2 = runCatalogMetadataSync({
      trigger: 'manual',
      syncPjsk,
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
    });

    expect(syncPjsk).toHaveBeenCalledTimes(1);
    expect(getCatalogSyncSnapshot().status).toBe('syncing');

    resolvePjsk({
      discoveredEpisodes: 2,
      discoveredEvents: 1,
      totalUserEpisodes: 2,
      version: 'cn-events-999',
      syncedAt: '2026-12-07T02:00:00.000Z',
    });

    const [snap1, snap2] = await Promise.all([run1, run2]);
    expect(snap1).toBe(snap2);
    expect(snap1.status).toBe('updated');
    expect(snap1.addedEpisodes).toBe(2);

    // Explicit cancel aborts in-flight sync and returns snapshot to idle
    let capturedSignal: AbortSignal | undefined;
    const pendingSync = runCatalogMetadataSync({
      trigger: 'manual',
      syncPjsk: ({ signal }) => {
        capturedSignal = signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      },
      syncGfl1: noopGfl1,
      isDesktop: () => false,
      isOnline: () => true,
    });
    expect(getCatalogSyncSnapshot().status).toBe('syncing');
    cancelCatalogSync();
    expect(capturedSignal?.aborted).toBe(true);
    expect(getCatalogSyncSnapshot().status).toBe('idle');
    await pendingSync;
    expect(getCatalogSyncSnapshot().status).toBe('idle');
  });
});
