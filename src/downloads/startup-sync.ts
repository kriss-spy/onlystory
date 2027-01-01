import { baLibraryTransport, hasBaLibraryServer } from './ba-library-server';
import type { BaRegion } from './ba-config';
import {
  checkBaCatalogVersion,
  hasPendingJapanTranslations,
  syncBaLiveCatalog,
  type BaCatalogVersionCheck,
  type BaLiveSyncOptions,
  type BaLiveSyncResult,
  type BaVersionCheckOptions,
} from './ba-live';
import {
  syncPjskLiveCatalog,
  type PjskLiveRegion,
  type PjskLiveSyncOptions,
  type PjskLiveSyncResult,
} from './pjsk-live';
import {
  syncGfl1LiveCatalog,
  type Gfl1LiveSyncOptions,
  type Gfl1LiveSyncResult,
} from './gfl1-live';
import { getUserCatalogSnapshot, hydrateUserCatalog } from './user-catalog';

export type SyncGameId = 'pjsk' | 'ba' | 'gfl1';

export type CatalogSyncStatus =
  | 'idle'
  | 'syncing'
  | 'up-to-date'
  | 'updated'
  | 'snapshot'
  | 'offline'
  | 'error';

export type GameSyncStatus = CatalogSyncStatus | 'skipped';

export interface GameSyncProgress {
  status: GameSyncStatus;
  lastSyncedAt?: string;
  addedEpisodes: number;
  addedEvents: number;
  version?: string;
  skippedUnchanged?: boolean;
  unavailableCatalog?: string;
  message?: string;
  error?: string;
}

export interface CatalogSyncSnapshot {
  status: CatalogSyncStatus;
  trigger: 'startup' | 'manual' | null;
  startedAt?: string;
  lastCheckedAt?: string;
  addedEpisodes: number;
  addedEvents: number;
  // Untargeted games keep previous results for Storage, not this run's summary.
  targetGames: SyncGameId[];
  games: Record<SyncGameId, GameSyncProgress>;
}

export interface CatalogSyncRunOptions {
  games?: SyncGameId[];
  force?: boolean;
  trigger?: 'startup' | 'manual';
  pjskRegion?: PjskLiveRegion;
  baRegion?: BaRegion;
  fetchImpl?: typeof fetch;
  desktopFetch?: BaVersionCheckOptions['desktopFetch'];
  readCatalogAsset?: BaLiveSyncOptions['readCatalogAsset'];
  readDatabaseKey?: BaLiveSyncOptions['readDatabaseKey'];
  onProgress?: (game: SyncGameId, message: string) => void;
  /** Allow running in `browser-test` mode even for startup trigger (testing hook). */
  allowInBrowserTest?: boolean;
  /** Optional dependency overrides for deterministic tests. */
  syncPjsk?: (options: PjskLiveSyncOptions) => Promise<PjskLiveSyncResult>;
  checkBaVersion?: (
    options: BaVersionCheckOptions,
  ) => Promise<BaCatalogVersionCheck>;
  syncBa?: (options: BaLiveSyncOptions) => Promise<BaLiveSyncResult>;
  syncGfl1?: (options: Gfl1LiveSyncOptions) => Promise<Gfl1LiveSyncResult>;
  isOnline?: () => boolean;
  isDesktop?: () => boolean;
  isBrowserTest?: () => boolean;
}

export interface ScheduleStartupSyncOptions {
  enabled?: boolean;
  delayMs?: number;
  idleTimeoutMs?: number;
  runOptions?: CatalogSyncRunOptions;
  onStart?: () => void;
  onComplete?: (snapshot: CatalogSyncSnapshot) => void;
}

const DEFAULT_GAMES: readonly SyncGameId[] = ['pjsk', 'ba', 'gfl1'];

function createInitialGameProgress(game: SyncGameId): GameSyncProgress {
  const persisted = getUserCatalogSnapshot().syncState[game];
  return {
    status: 'idle',
    ...(persisted?.lastSyncedAt
      ? { lastSyncedAt: persisted.lastSyncedAt }
      : {}),
    ...(persisted?.version ? { version: persisted.version } : {}),
    addedEpisodes: 0,
    addedEvents: 0,
  };
}

function createInitialSnapshot(): CatalogSyncSnapshot {
  return {
    status: 'idle',
    trigger: null,
    targetGames: [],
    addedEpisodes: 0,
    addedEvents: 0,
    games: {
      pjsk: createInitialGameProgress('pjsk'),
      ba: createInitialGameProgress('ba'),
      gfl1: createInitialGameProgress('gfl1'),
    },
  };
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

function defaultIsDesktop(): boolean {
  return typeof window !== 'undefined' && !!window.onlystoryDesktop;
}

function defaultIsBrowserTest(): boolean {
  return import.meta.env.MODE === 'browser-test';
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (
    (error as { name?: string }).name === 'AbortError' ||
    (error instanceof DOMException && error.name === 'AbortError')
  );
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

let snapshot: CatalogSyncSnapshot = createInitialSnapshot();
const listeners = new Set<() => void>();

interface ActiveRun {
  id: number;
  promise: Promise<CatalogSyncSnapshot>;
  controller: AbortController;
  games: Set<SyncGameId>;
  force: boolean;
}

let runSeq = 0;
let activeRun: ActiveRun | null = null;

function publish(next: CatalogSyncSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeCatalogSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCatalogSyncSnapshot(): CatalogSyncSnapshot {
  return snapshot;
}

function normalizeGames(games?: SyncGameId[]): SyncGameId[] {
  if (!games?.length) return [...DEFAULT_GAMES];
  const unique: SyncGameId[] = [];
  for (const game of games) {
    if (DEFAULT_GAMES.includes(game) && !unique.includes(game)) {
      unique.push(game);
    }
  }
  return unique.length ? unique : [...DEFAULT_GAMES];
}

export function isBaSnapshot(version?: string) {
  return !!version && /^(JP|Global) snapshot /i.test(version);
}

function computeOverallStatus(
  targetGames: SyncGameId[],
  gamesState: Record<SyncGameId, GameSyncProgress>,
): { status: CatalogSyncStatus; addedEpisodes: number; addedEvents: number } {
  const outcomes = targetGames.map((game) => gamesState[game]);
  // An alert and a positive discovery count can coexist.
  const status =
    (['error', 'offline', 'snapshot', 'updated', 'up-to-date'] as const).find(
      (status) => outcomes.some((game) => game.status === status),
    ) ?? 'idle';
  return {
    status,
    addedEpisodes: outcomes.reduce(
      (count, game) => count + game.addedEpisodes,
      0,
    ),
    addedEvents: outcomes.reduce((count, game) => count + game.addedEvents, 0),
  };
}

const gameNames = {
  pjsk: 'Project SEKAI',
  ba: 'Blue Archive',
  gfl1: "Girls' Frontline 1",
};

export function catalogSyncSummary(
  result: CatalogSyncSnapshot,
  t: (message: string, params?: Record<string, string | number>) => string,
) {
  if (result.status === 'idle') return '';
  if (result.status === 'offline')
    return t('Offline. Showing cached story catalog.');
  if (result.status === 'syncing') {
    const active = result.targetGames
      .map((id) => result.games[id])
      .find((game) => game.status === 'syncing' && game.message);
    return t(active?.message ?? 'Syncing story catalog…');
  }
  return result.targetGames
    .flatMap((id) => {
      const { status, addedEpisodes, version, unavailableCatalog } =
        result.games[id];
      const game = gameNames[id];
      if (status === 'error') return [t('{game} sync failed', { game })];
      if (status === 'up-to-date') return [t('{game} unchanged', { game })];
      if (status !== 'snapshot' && status !== 'updated') return [];
      const source =
        status === 'snapshot' && version
          ? unavailableCatalog
            ? t('Blue Archive {version} ({catalog} catalog unavailable)', {
                version,
                catalog: unavailableCatalog,
              })
            : t('Blue Archive {version} (live version unavailable)', {
                version,
              })
          : game;
      if (!addedEpisodes) return [source];
      return [
        addedEpisodes === 1
          ? t('{source} added 1 story', { source })
          : t('{source} added {count} stories', {
              source,
              count: addedEpisodes,
            }),
      ];
    })
    .join(' · ');
}

export function cancelCatalogSync(): void {
  const current = activeRun;
  if (current) {
    activeRun = null;
    runSeq++;
    current.controller.abort();
  }
  if (snapshot.status === 'syncing') {
    const nextGames: Record<SyncGameId, GameSyncProgress> = {
      pjsk:
        snapshot.games.pjsk.status === 'syncing'
          ? {
              ...snapshot.games.pjsk,
              status: 'idle',
              message: undefined,
            }
          : snapshot.games.pjsk,
      ba:
        snapshot.games.ba.status === 'syncing'
          ? {
              ...snapshot.games.ba,
              status: 'idle',
              message: undefined,
            }
          : snapshot.games.ba,
      gfl1:
        snapshot.games.gfl1.status === 'syncing'
          ? {
              ...snapshot.games.gfl1,
              status: 'idle',
              message: undefined,
            }
          : snapshot.games.gfl1,
    };
    publish({
      ...snapshot,
      status: 'idle',
      games: nextGames,
    });
  }
}

export async function runCatalogMetadataSync(
  options: CatalogSyncRunOptions = {},
): Promise<CatalogSyncSnapshot> {
  const trigger = options.trigger ?? 'manual';
  // A matching server version cannot tell us whether local listings were
  // removed. Manual sync rescans for missing stories, including on upgrades.
  const force = options.force ?? trigger === 'manual';
  const targetGames = normalizeGames(options.games);
  const isBrowserTest = options.isBrowserTest ?? defaultIsBrowserTest;

  // Never make unsolicited live external network calls in browser-test mode
  // unless explicitly triggered manually or opted in by a test.
  if (trigger === 'startup' && isBrowserTest() && !options.allowInBrowserTest) {
    return snapshot;
  }

  // Single-flight coalescing: reuse an active run that already covers all
  // requested games (unless the caller requests a forced refresh over a
  // non-forced run).
  if (activeRun) {
    const coversAll = targetGames.every((g) => activeRun!.games.has(g));
    if (coversAll && (!force || activeRun.force)) {
      return activeRun.promise;
    }
    if (force && !activeRun.force) {
      cancelCatalogSync();
    } else {
      await activeRun.promise.catch(() => {});
    }
  }

  const isOnline = options.isOnline ?? defaultIsOnline;
  const isDesktop = options.isDesktop ?? defaultIsDesktop;
  const now = new Date().toISOString();

  if (!isOnline()) {
    const persisted = getUserCatalogSnapshot().syncState;
    const nextGames: Record<SyncGameId, GameSyncProgress> = {
      ...snapshot.games,
    };
    for (const game of targetGames) {
      const prev = persisted[game];
      if (game === 'ba' && !isDesktop()) {
        nextGames.ba = {
          status: 'skipped',
          ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
          ...(prev?.version ? { version: prev.version } : {}),
          addedEpisodes: 0,
          addedEvents: 0,
        };
      } else {
        nextGames[game] = {
          status: 'offline',
          ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
          ...(prev?.version ? { version: prev.version } : {}),
          addedEpisodes: 0,
          addedEvents: 0,
        };
      }
    }
    const offlineSnapshot: CatalogSyncSnapshot = {
      status: 'offline',
      targetGames,
      trigger,
      lastCheckedAt: now,
      addedEpisodes: 0,
      addedEvents: 0,
      games: nextGames,
    };
    publish(offlineSnapshot);
    return offlineSnapshot;
  }

  const myRunId = ++runSeq;
  const controller = new AbortController();
  const { signal } = controller;

  const isStale = () => signal.aborted || myRunId !== runSeq;

  const persisted = getUserCatalogSnapshot().syncState;
  const startingGames: Record<SyncGameId, GameSyncProgress> = {
    pjsk: targetGames.includes('pjsk')
      ? {
          status: 'syncing',
          ...(persisted.pjsk?.lastSyncedAt
            ? { lastSyncedAt: persisted.pjsk.lastSyncedAt }
            : {}),
          ...(persisted.pjsk?.version
            ? { version: persisted.pjsk.version }
            : {}),
          addedEpisodes: 0,
          addedEvents: 0,
        }
      : snapshot.games.pjsk,
    ba: targetGames.includes('ba')
      ? {
          status: 'syncing',
          lastSyncedAt: persisted.ba?.lastSyncedAt,
          version: persisted.ba?.version,
          addedEpisodes: 0,
          addedEvents: 0,
        }
      : snapshot.games.ba,
    gfl1: targetGames.includes('gfl1')
      ? {
          status: 'syncing',
          ...(persisted.gfl1?.lastSyncedAt
            ? { lastSyncedAt: persisted.gfl1.lastSyncedAt }
            : {}),
          ...(persisted.gfl1?.version
            ? { version: persisted.gfl1.version }
            : {}),
          addedEpisodes: 0,
          addedEvents: 0,
        }
      : snapshot.games.gfl1,
  };

  publish({
    status: 'syncing',
    targetGames,
    trigger,
    startedAt: now,
    lastCheckedAt: snapshot.lastCheckedAt,
    addedEpisodes: 0,
    addedEvents: 0,
    games: startingGames,
  });

  const updateGameProgress = (
    game: SyncGameId,
    patch: Partial<GameSyncProgress>,
  ) => {
    if (isStale()) return;
    publish({
      ...snapshot,
      games: {
        ...snapshot.games,
        [game]: {
          ...snapshot.games[game],
          ...patch,
        },
      },
    });
  };

  const syncPjskFn = options.syncPjsk ?? syncPjskLiveCatalog;
  const checkBaVersionFn = options.checkBaVersion ?? checkBaCatalogVersion;
  const syncBaFn = options.syncBa ?? syncBaLiveCatalog;
  const syncGfl1Fn = options.syncGfl1 ?? syncGfl1LiveCatalog;

  const runPjsk = async (): Promise<GameSyncProgress> => {
    try {
      const result = await syncPjskFn({
        region: options.pjskRegion,
        fetchImpl: options.fetchImpl,
        signal,
        onProgress: (msg) => {
          updateGameProgress('pjsk', { message: msg });
          options.onProgress?.('pjsk', msg);
        },
      });
      return {
        status: result.discoveredEpisodes > 0 ? 'updated' : 'up-to-date',
        lastSyncedAt: result.syncedAt,
        addedEpisodes: result.discoveredEpisodes,
        addedEvents: result.discoveredEvents,
        version: result.version,
        skippedUnchanged: result.discoveredEpisodes === 0,
      };
    } catch (error) {
      if (isStale() || isAbortError(error)) {
        return snapshot.games.pjsk;
      }
      const prev = getUserCatalogSnapshot().syncState.pjsk;
      return {
        status: 'error',
        ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
        ...(prev?.version ? { version: prev.version } : {}),
        addedEpisodes: 0,
        addedEvents: 0,
        error: errorMessage(error, 'Project SEKAI sync failed.'),
      };
    }
  };

  const runBa = async (): Promise<GameSyncProgress> => {
    // A first BA sync transfers the full database. Let browser users start
    // that explicitly, then include it in subsequent automatic checks.
    const desktop = isDesktop();
    const prev = getUserCatalogSnapshot().syncState.ba;
    if (
      (trigger === 'startup' &&
        !prev?.tableCatalogUrl &&
        (!desktop ||
          globalThis.window?.onlystoryDesktop?.platform === 'android')) ||
      (!desktop && !(await hasBaLibraryServer()))
    ) {
      return {
        status: 'skipped',
        ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
        ...(prev?.version ? { version: prev.version } : {}),
        addedEpisodes: 0,
        addedEvents: 0,
      };
    }
    if (isStale()) return snapshot.games.ba;
    const region = options.baRegion ?? prev?.region ?? 'jp';
    const transport = desktop ? options : baLibraryTransport(signal, region);
    try {
      updateGameProgress('ba', {
        message: 'Checking Blue Archive catalog version…',
      });
      options.onProgress?.('ba', 'Checking Blue Archive catalog version…');
      const versionCheck = await checkBaVersionFn({
        region,
        fetchImpl: transport.fetchImpl,
        desktopFetch: options.desktopFetch,
        signal,
      });
      if (isStale()) return snapshot.games.ba;

      if (
        versionCheck.upToDate &&
        !force &&
        !(region === 'jp' && hasPendingJapanTranslations())
      ) {
        const prev = getUserCatalogSnapshot().syncState.ba;
        return {
          status: isBaSnapshot(versionCheck.latestVersion)
            ? 'snapshot'
            : 'up-to-date',
          lastSyncedAt: prev?.lastSyncedAt ?? new Date().toISOString(),
          addedEpisodes: 0,
          addedEvents: 0,
          version: versionCheck.latestVersion,
          skippedUnchanged: true,
        };
      }

      const result = await syncBaFn({
        region,
        force,
        versionCheck,
        fetchImpl: transport.fetchImpl,
        desktopFetch: options.desktopFetch,
        readCatalogAsset: transport.readCatalogAsset,
        readDatabaseKey: transport.readDatabaseKey,
        signal,
        onProgress: (msg) => {
          updateGameProgress('ba', { message: msg });
          options.onProgress?.('ba', msg);
        },
      });
      return {
        status: isBaSnapshot(result.version)
          ? 'snapshot'
          : result.discoveredEpisodes > 0
            ? 'updated'
            : 'up-to-date',
        lastSyncedAt: result.syncedAt,
        addedEpisodes: result.discoveredEpisodes,
        addedEvents: result.discoveredEvents,
        version: result.version,
        skippedUnchanged: result.skipped,
        ...(isBaSnapshot(result.version) &&
        !isBaSnapshot(versionCheck.latestVersion)
          ? { unavailableCatalog: versionCheck.latestVersion }
          : {}),
      };
    } catch (error) {
      if (isStale() || isAbortError(error)) {
        return snapshot.games.ba;
      }
      const prev = getUserCatalogSnapshot().syncState.ba;
      return {
        status: 'error',
        ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
        ...(prev?.version ? { version: prev.version } : {}),
        addedEpisodes: 0,
        addedEvents: 0,
        error: errorMessage(error, 'Blue Archive sync failed.'),
      };
    }
  };

  const runGfl1 = async (): Promise<GameSyncProgress> => {
    try {
      const result = await syncGfl1Fn({
        force,
        fetchImpl: options.fetchImpl,
        desktopFetch: options.desktopFetch,
        signal,
        onProgress: (msg) => {
          updateGameProgress('gfl1', { message: msg });
          options.onProgress?.('gfl1', msg);
        },
      });
      return {
        status: result.addedEpisodes > 0 ? 'updated' : 'up-to-date',
        lastSyncedAt: new Date().toISOString(),
        addedEpisodes: result.addedEpisodes,
        addedEvents: result.addedEvents,
        version: result.version,
        skippedUnchanged: result.skippedUnchanged,
      };
    } catch (error) {
      if (isStale() || isAbortError(error)) {
        return snapshot.games.gfl1;
      }
      const prev = getUserCatalogSnapshot().syncState.gfl1;
      return {
        status: 'error',
        ...(prev?.lastSyncedAt ? { lastSyncedAt: prev.lastSyncedAt } : {}),
        ...(prev?.version ? { version: prev.version } : {}),
        addedEpisodes: 0,
        addedEvents: 0,
        error: errorMessage(error, "Girls' Frontline 1 sync failed."),
      };
    }
  };

  const promise = (async (): Promise<CatalogSyncSnapshot> => {
    try {
      const results = await Promise.all(
        targetGames.map(async (game) => {
          const outcome =
            game === 'pjsk'
              ? await runPjsk()
              : game === 'ba'
                ? await runBa()
                : await runGfl1();
          if (!isStale()) {
            updateGameProgress(game, outcome);
          }
          return [game, outcome] as const;
        }),
      );

      if (isStale()) return snapshot;

      const finalGames: Record<SyncGameId, GameSyncProgress> = {
        ...snapshot.games,
      };
      for (const [game, outcome] of results) {
        finalGames[game] = outcome;
      }

      const summary = computeOverallStatus(targetGames, finalGames);
      const finished: CatalogSyncSnapshot = {
        status: summary.status,
        targetGames,
        trigger,
        startedAt: now,
        lastCheckedAt: new Date().toISOString(),
        addedEpisodes: summary.addedEpisodes,
        addedEvents: summary.addedEvents,
        games: finalGames,
      };
      publish(finished);
      return finished;
    } finally {
      if (activeRun?.id === myRunId) {
        activeRun = null;
      }
    }
  })();

  activeRun = {
    id: myRunId,
    promise,
    controller,
    games: new Set(targetGames),
    force,
  };

  return promise;
}

/**
 * Schedules a non-blocking startup metadata sync after user catalog hydration,
 * deferred to browser idle time (or a short timeout fallback) so initial render
 * and catalog/reader interactivity are never delayed.
 */
export function scheduleStartupMetadataSync(
  options: ScheduleStartupSyncOptions = {},
): () => void {
  if (options.enabled === false) return () => {};
  const isBrowserTest =
    options.runOptions?.isBrowserTest ?? defaultIsBrowserTest;
  if (isBrowserTest() && !options.runOptions?.allowInBrowserTest) {
    return () => {};
  }

  let canceled = false;
  let idleId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const cancelScheduledHandle = () => {
    if (
      idleId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(idleId);
      idleId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const triggerSync = () => {
    idleId = null;
    timerId = null;
    if (canceled) return;
    options.onStart?.();
    void runCatalogMetadataSync({
      ...options.runOptions,
      trigger: 'startup',
    }).then((result) => {
      if (!canceled) options.onComplete?.(result);
    });
  };

  const enqueueDeferred = () => {
    if (canceled) return;
    if (typeof options.delayMs === 'number' && options.delayMs >= 0) {
      timerId = setTimeout(triggerSync, options.delayMs);
      return;
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      idleId = window.requestIdleCallback(triggerSync, {
        timeout: options.idleTimeoutMs ?? 2500,
      });
    } else {
      timerId = setTimeout(triggerSync, 200);
    }
  };

  void hydrateUserCatalog()
    .catch(() => {})
    .then(() => {
      enqueueDeferred();
    });

  return () => {
    canceled = true;
    cancelScheduledHandle();
  };
}

export function resetCatalogSyncForTests(): void {
  if (activeRun) {
    activeRun.controller.abort();
    activeRun = null;
  }
  runSeq++;
  snapshot = createInitialSnapshot();
  for (const listener of listeners) listener();
}
