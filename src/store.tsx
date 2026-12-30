import { serializeProfile } from './profile-json';
import {
  restoreRussianPack,
  russianPack,
  subscribeRussian,
} from './downloads/ba/russian';
import { migrateContinuationProgress } from './downloads/ba-continuation-progress';
import { PjskSourceChangedError } from './downloads/pjsk-recipe';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import {
  emptyData,
  mergeData,
  parseData,
  gamePreferences,
  saveProgress,
  setReadStatus,
} from './model';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  isBaImport,
  isDynamicBa,
  isDynamicGfl1,
  isDynamicPjsk,
  hasOnlineSource,
} from './downloads/providers';
import {
  getUserCatalogSnapshot,
  hydrateUserCatalog,
  hydrateStartupCatalog,
  removeUserCollection,
  removeUserEpisodes,
  subscribeUserCatalog,
  type UserCatalogSnapshot,
} from './downloads/user-catalog';
import {
  getCatalogSyncSnapshot,
  runCatalogMetadataSync,
  scheduleStartupMetadataSync,
  subscribeCatalogSync,
  type CatalogSyncSnapshot,
  type SyncGameId,
} from './downloads/startup-sync';
import type { BaRegion } from './downloads/ba-config';
import { loadEpisode, episodeById } from './content';
import {
  verifyBaInstallation,
  verifyBaReader,
} from './downloads/ba/completeness';
import { referenceOutput } from './downloads/ba/reference-art';
import { canRepairBa } from './downloads/ba/repair';
import {
  HISTORY_KEY,
  restoreTransfers,
  readTransferHistory,
  persistTransfer,
} from './download-status';
import { useLocalLibrary } from './hooks';
import { missingPjskInstallations } from './downloads/pjsk-startup';
import {
  savePjskInventory,
  installationFiles,
} from './downloads/pjsk-inventory';
import type {
  AppData,
  Bookmark,
  Episode,
  GameId,
  Preferences,
  ReadingSave,
} from './model';
import {
  downloadAsset,
  MEDIA_DOWNLOAD_CONCURRENCY,
  selectedSceneFiles,
  migrateMediaCache,
  matchMedia,
} from './media-storage';
import { acquireLibraryLock, withMediaLock } from './media-lock';
import {
  cancelRemoval,
  reclaimRemovedMedia,
  requestRemovalScan,
  retainRemovedMedia,
  REMOVAL_RETENTION_MS,
  restoreRemovedInstallations,
} from './media-reclamation';

export const STORAGE_KEY = 'onlystory.v1';
const CACHE_NAME = 'onlystory.media.v1';
export const isInstalled = (data: AppData, episode: Episode) => {
  const installation = data.installations?.[episode.id];
  const p = gamePreferences(data.preferences, episode.game);
  return (
    data.installed[episode.id] === true &&
    !!installation &&
    installation.baIntegrity !== 'failed' &&
    (!episode.content?.continuation ||
      installation.files.includes(episode.content.url)) &&
    installation.voices.includes(p.voice) &&
    (!installation.variants ||
      installation.variants.includes(`${p.textVariant}:${p.voice}`))
  );
};
interface Notice {
  message: string | CatalogSyncSnapshot;
  params?: Record<string, string | number>;
  action?: { label: string; run: () => void };
}
export interface Transfer {
  finishedAt?: number;
  episodeId: string;
  status: 'downloading' | 'complete' | 'failed' | 'canceled';
  bytes: number;
  total: number;
  filesDone?: number;
  filesTotal?: number;
  fileProgress?: number;
  fraction?: number;
  error?: string;
  message?: string;
}
interface Store {
  data: AppData;
  setData: Dispatch<SetStateAction<AppData>>;
  preferences: (patch: Partial<Preferences>) => void;
  save: (save: ReadingSave) => void;
  markRead: (episodes: Episode[], read: boolean) => void;
  bookmark: (episode: Episode, save: ReadingSave, label: string) => void;
  notify: (
    message: Notice['message'],
    action?: Notice['action'],
    params?: Record<string, string | number>,
  ) => void;
  notice: Notice | null;
  dismiss: () => void;
  transfers: Record<string, Transfer>;
  download: (
    episode: Episode,
    files?: File[],
    movieSoundtracks?: File[],
    cutsceneRenders?: File[],
  ) => void;
  cancel: (id: string) => void;
  remove: (episode: Episode | Episode[]) => void;
  removeDiscovered: (
    target: { episodeIds: string[] } | { game: GameId; collectionId: string },
  ) => Promise<void>;
  userCatalog: UserCatalogSnapshot;
  catalogSync: CatalogSyncSnapshot;
  checkForCatalogUpdates: (options?: {
    games?: SyncGameId[];
    force?: boolean;
    baRegion?: BaRegion;
  }) => Promise<CatalogSyncSnapshot>;
  importBackup: (file: File) => Promise<void>;
  exportBackup: () => void;
}
let initialProblem = '';
let preserveUnreadableStorage = false;
function load(): AppData {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseData(JSON.parse(raw)) : emptyData();
  } catch {
    initialProblem =
      'Browser storage could not be read. Progress will only last for this session unless you export a backup.';
    if (raw) {
      try {
        localStorage.setItem('onlystory.recovery', raw);
        initialProblem =
          'Saved data could not be read. The original was preserved in onlystory.recovery in browser storage.';
      } catch {
        preserveUnreadableStorage = true;
        initialProblem =
          'Saved data is unreadable and could not be backed up. The original has been kept. Browser storage may be full or disabled.';
      }
    }
    return emptyData();
  }
}
const Context = createContext<Store | null>(null);
const controllers = new Map<string, AbortController>();
export function AppProvider({ children }: { children: ReactNode }) {
  const localLibrary = useLocalLibrary();
  const navigate = useNavigate();
  const catalog = useSyncExternalStore(
    subscribeUserCatalog,
    getUserCatalogSnapshot,
  );
  const russian = useSyncExternalStore(subscribeRussian, russianPack);
  useEffect(() => {
    void restoreRussianPack();
  }, []);
  // Notify views memoized by episode list when the optional pack changes.
  // Never write its transient language flags into the synced catalog.
  const userCatalog = useMemo(
    () => (russian ? { ...catalog, episodes: [...catalog.episodes] } : catalog),
    [catalog, russian],
  );
  const catalogSync = useSyncExternalStore(
    subscribeCatalogSync,
    getCatalogSyncSnapshot,
  );
  const [data, setData] = useState<AppData>(load);
  useEffect(() => {
    setData((old) => migrateContinuationProgress(old, userCatalog.episodes));
  }, [userCatalog.episodes]);
  const latestData = useRef(data);
  latestData.current = data;
  const [notice, setNotice] = useState<Notice | null>(() =>
    initialProblem ? { message: initialProblem } : null,
  );
  const [transfers, setTransfers] = useState<Record<string, Transfer>>(() => {
    try {
      return readTransferHistory(localStorage);
    } catch {
      return {};
    }
  });
  const seenTransfers = useRef(transfers);
  useEffect(() => {
    const changed = Object.entries(transfers)
      .filter(
        ([id, job]) =>
          job !== seenTransfers.current[id] && job.status !== 'downloading',
      )
      .map(([, job]) => job);
    seenTransfers.current = transfers;
    if (!changed.length) return;
    void withMediaLock('onlystory:download-history', undefined, async () => {
      for (const job of changed) persistTransfer(localStorage, job);
    }).catch(() => {
      /* Downloads continue if history storage is unavailable. */
    });
  }, [transfers]);
  useEffect(() => {
    const syncHistory = (event: StorageEvent) => {
      if (!event.key?.startsWith(`${HISTORY_KEY}:`) || !event.newValue) return;
      const incoming = restoreTransfers(event.newValue);
      setTransfers((old) => {
        const next = { ...old };
        for (const [id, job] of Object.entries(incoming)) {
          if (old[id]?.status === 'downloading') continue;
          if ((job.finishedAt ?? 0) >= (old[id]?.finishedAt ?? 0))
            next[id] = job;
        }
        return next;
      });
    };
    window.addEventListener('storage', syncHistory);
    return () => window.removeEventListener('storage', syncHistory);
  }, []);
  const notify = useCallback(
    (
      message: Notice['message'],
      action?: Notice['action'],
      params?: Record<string, string | number>,
    ) => {
      setNotice({ message, action, params });
    },
    [],
  );
  const startupSyncStarted = useRef(false);
  useEffect(() => {
    let canceled = false;
    let cancelScheduled: (() => void) | undefined;
    void hydrateStartupCatalog().then(() => {
      if (canceled || startupSyncStarted.current) return;
      if (latestData.current.preferences.autoSyncOnStartup === false) return;
      cancelScheduled = scheduleStartupMetadataSync({
        enabled: true,
        onStart: () => {
          startupSyncStarted.current = true;
        },
        onComplete: (result) => {
          if (result.addedEpisodes > 0) notify(result);
        },
      });
    });
    return () => {
      canceled = true;
      cancelScheduled?.();
    };
  }, [notify]);
  const checkForCatalogUpdates = useCallback(
    async (options?: {
      games?: SyncGameId[];
      force?: boolean;
      baRegion?: BaRegion;
    }): Promise<CatalogSyncSnapshot> => {
      await hydrateUserCatalog();
      const result = await runCatalogMetadataSync({
        games: options?.games,
        force: options?.force,
        baRegion: options?.baRegion,
        trigger: 'manual',
      });
      if (result.status !== 'idle' && result.status !== 'syncing')
        notify(result);
      return result;
    },
    [notify],
  );
  useEffect(() => {
    const cleanup = () => {
      void reclaimRemovedMedia(
        () => {
          // Read after acquiring the exclusive lock, including other windows' installs.
          const raw = localStorage.getItem(STORAGE_KEY);
          return raw ? parseData(JSON.parse(raw)) : latestData.current;
        },
        { dryRun: false },
      )
        .then((report) => {
          if (report.files.length)
            window.dispatchEvent(new Event('onlystory:storage-changed'));
        })
        .catch(() => {});
    };
    cleanup();
    const timer = window.setInterval(cleanup, 15_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let active = true;
    const scan = new AbortController();
    void (async () => {
      if (!('caches' in window)) return;
      await Promise.all([
        migrateMediaCache().catch(() => {}),
        hydrateStartupCatalog(),
      ]);
      const verifiedBaSizes = new Map<string, number>();
      const cache = await caches.open(CACHE_NAME);
      const missing = new Map<string, boolean>();
      const checked = new Map<string, boolean>();
      const pjskFiles = new Map<string, string[]>();
      const scanned = latestData.current;
      for (const id of Object.keys(scanned.installed)) {
        const installation = scanned.installations?.[id];
        if (!active) return;
        if (!latestData.current.installed[id] || controllers.has(id)) continue;
        const episode = episodeById(id);
        const ba =
          episode?.content?.format === 'ba-text-v1' && episode.content.sceneUrl
            ? episode
            : undefined;
        if (!installation) {
          if (ba && canRepairBa(ba)) missing.set(id, true);
          continue;
        }
        try {
          if (ba) {
            await verifyBaInstallation(
              cache,
              ba,
              installation.files,
              scan.signal,
              verifiedBaSizes,
            );
            continue;
          }
          const files = await installationFiles(cache, id, installation.files);
          if (episode?.content?.format === 'pjsk-text-v1') {
            pjskFiles.set(id, files);
            continue;
          }
          for (const url of files) {
            if (!active) return;
            if (!checked.has(url))
              checked.set(url, !!(await matchMedia(cache, url)));
            if (!checked.get(url)) {
              missing.set(id, false);
              break;
            }
          }
        } catch {
          missing.set(id, !!ba && canRepairBa(ba));
        }
      }
      for (const id of await missingPjskInstallations(
        cache,
        pjskFiles,
        () => active,
      ))
        missing.set(id, false);
      if (active && missing.size)
        setData((old) => {
          const installed = { ...old.installed };
          const installations = { ...old.installations };
          for (const [id, repair] of missing) {
            if (
              !installed[id] ||
              controllers.has(id) ||
              installations[id] !== scanned.installations?.[id]
            )
              continue;
            installed[id] = false;
            if (repair || episodeById(id)?.content?.format === 'ba-text-v1')
              installations[id] = {
                ...(installations[id] ?? { files: [], voices: [] }),
                baIntegrity: 'failed',
                repairPending: repair,
              };
          }
          return { ...old, installed, installations };
        });
    })().catch(() => {});
    return () => {
      active = false;
      scan.abort();
    };
  }, []);
  // React can batch several storage events with a local edit. Only the exact
  // snapshots received from other tabs are already persisted.
  const remoteSnapshots = useRef(new WeakSet<AppData>());
  useEffect(() => {
    if (preserveUnreadableStorage || remoteSnapshots.current.has(data)) return;
    try {
      localStorage.setItem(STORAGE_KEY, serializeProfile(data));
    } catch {
      notify(
        'Local storage is unavailable or full. Export your progress before leaving.',
      );
    }
  }, [data, notify]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        // A newer write may have superseded this queued event.
        if (
          event.storageArea !== localStorage ||
          localStorage.getItem(STORAGE_KEY) !== event.newValue
        )
          return;
        const next = parseData(JSON.parse(event.newValue));
        // A removal from an older tab may have no cache marker.
        for (const id in next.installed) {
          if (
            !next.installed[id] &&
            latestData.current.installed[id] !== false
          ) {
            requestRemovalScan();
            break;
          }
        }
        remoteSnapshots.current.add(next);
        setData(next);
      } catch {
        notify(
          'Another tab wrote unreadable progress. This tab has kept its current state.',
        );
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [notify]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.motion = data.preferences.reducedMotion ? 'reduced' : 'normal';
  }, [data.preferences.reducedMotion]);
  const preferences = useCallback(
    (patch: Partial<Preferences>) =>
      setData((old) => ({
        ...old,
        preferences: { ...old.preferences, ...patch },
      })),
    [],
  );
  const save = useCallback((value: ReadingSave) => {
    const now = Date.now();
    setData((old) => saveProgress(old, value, now));
  }, []);
  const markRead = useCallback((episodes: Episode[], read: boolean) => {
    const now = Date.now();
    setData((old) => setReadStatus(old, episodes, read, now));
  }, []);
  const bookmark = useCallback(
    (episode: Episode, snapshot: ReadingSave, label: string) => {
      const id = `${episode.id}:${snapshot.frames.at(-1)!.node}:${JSON.stringify(snapshot.frames.at(-1)!.answers)}`;
      setData((old) => {
        const existing = old.bookmarks.find((b) => b.id === id);
        return {
          ...old,
          bookmarks: existing
            ? old.bookmarks.filter((b) => b.id !== id)
            : [
                ...old.bookmarks,
                {
                  id,
                  episodeId: episode.id,
                  snapshot: structuredClone(snapshot),
                  label,
                  createdAt: new Date().toISOString(),
                } satisfies Bookmark,
              ],
        };
      });
    },
    [],
  );
  const download = useCallback(
    (
      catalogEpisode: Episode,
      originals?: File[],
      movieSoundtracks?: File[],
      cutsceneRenders?: File[],
    ) => {
      let episode = catalogEpisode;
      if (
        episode.origin === 'game' &&
        !hasOnlineSource(episode) &&
        localLibrary !== true
      ) {
        notify('This story does not have a verified downloader yet.');
        return;
      }
      if (isBaImport(episode) && !originals && !window.onlystoryDesktop) {
        navigate(`/downloads/${episode.id}`);
        return;
      }
      if (controllers.has(episode.id)) return;
      const controller = new AbortController();
      const p = gamePreferences(latestData.current.preferences, episode.game);
      const voice = p.voice;
      const gender = p.textVariant;
      controllers.set(episode.id, controller);
      setTransfers((old) => ({
        ...old,
        [episode.id]: {
          episodeId: episode.id,
          status: 'downloading',
          bytes: 0,
          total: 0,
        },
      }));
      void (async () => {
        let bytes = 0;
        let total = 0;
        let releaseLibrary = () => {};
        try {
          if (!('caches' in window))
            throw new Error(
              'Downloads need a secure browser context. Use localhost or HTTPS.',
            );
          releaseLibrary = await acquireLibraryLock(controller.signal);
          const cache = await caches.open(CACHE_NAME);
          let directFiles: string[] | undefined;
          let baIntegrity: 'verified' | 'warning' | undefined;
          if (isDynamicBa(episode)) {
            const { importDynamicBaChapter } =
              await import('./downloads/ba-live');
            directFiles = await importDynamicBaChapter(
              episode,
              originals,
              controller.signal,
              (progress) =>
                setTransfers((old) => ({
                  ...old,
                  [episode.id]: {
                    episodeId: episode.id,
                    status: 'downloading',
                    ...progress,
                  },
                })),
              { movieSoundtracks, cutsceneRenders },
            );
          } else if (isBaImport(episode)) {
            const { importBaChapter } = await import('./downloads/ba');
            directFiles = await importBaChapter(
              episode,
              originals,
              controller.signal,
              (progress) =>
                setTransfers((old) => ({
                  ...old,
                  [episode.id]: {
                    episodeId: episode.id,
                    status: 'downloading',
                    ...progress,
                  },
                })),
            );
          } else if (isDynamicGfl1(episode)) {
            const { downloadDynamicGfl1Chapter } =
              await import('./downloads/gfl1-live');
            directFiles = await downloadDynamicGfl1Chapter(
              episode,
              cache,
              controller.signal,
              (progress) =>
                setTransfers((old) => ({
                  ...old,
                  [episode.id]: {
                    episodeId: episode.id,
                    status: 'downloading',
                    ...progress,
                  },
                })),
            );
          } else if (isDynamicPjsk(episode)) {
            const { downloadDynamicPjskChapter } =
              await import('./downloads/pjsk-live');
            directFiles = await downloadDynamicPjskChapter(
              episode,
              cache,
              controller.signal,
              (progress) =>
                setTransfers((old) => ({
                  ...old,
                  [episode.id]: {
                    episodeId: episode.id,
                    status: 'downloading',
                    ...progress,
                  },
                })),
            );
          } else if (episode.acquisition) {
            const { downloadPjskChapter } = await import('./downloads/pjsk');
            directFiles = await downloadPjskChapter(
              episode,
              cache,
              controller.signal,
              (progress) =>
                setTransfers((old) => ({
                  ...old,
                  [episode.id]: {
                    episodeId: episode.id,
                    status: 'downloading',
                    ...progress,
                  },
                })),
            );
          }
          const directBa =
            directFiles && episode.content?.format === 'ba-text-v1';
          if (
            directBa ||
            episode.content?.format === 'pjsk-text-v1' ||
            episode.content?.format === 'gfl1-story-v1'
          )
            episode = await loadEpisode(episode, !!directFiles);
          if (episode.renderer?.id === 'pjsk') {
            const { preloadScene } = await import('./playback/pjsk/PjskScene');
            await preloadScene();
          }
          if (
            episode.content?.sceneUrl &&
            episode.content.format === 'gfl2-text-v1'
          ) {
            const { preloadScene } =
              await import('./playback/gfl2/Gfl2EventScene');
            await preloadScene();
          }
          if (
            episode.content?.sceneUrl &&
            episode.content.format === 'ba-text-v1'
          )
            await import('./playback/ba/BaScene');
          void navigator.storage?.persist?.().catch(() => false);
          const initialProgram =
            episode.renderer?.id === 'gfl2-event'
              ? (episode.renderer
                  .payload as import('./playback/gfl2/event-types').EventProgram)
              : undefined;
          const allowed = initialProgram
            ? new Set(selectedSceneFiles(initialProgram, voice, gender))
            : undefined;
          const inventory = new Set(
            initialProgram?.files.map((file) => file.url),
          );
          let assets = episode.assets;
          if (directBa) {
            // The worker inventory includes every reference texture it wrote.
            assets = assets.filter((path) => !referenceOutput(path));
          } else if (directFiles && isDynamicGfl1(catalogEpisode)) {
            // The catalog lists files from a Steam export. Live compilation
            // produces its own complete inventory with different media names.
            assets = [];
          } else if (
            directFiles &&
            episode.game === 'pjsk' &&
            !isDynamicPjsk(catalogEpisode)
          ) {
            // The pinned text includes import-only evidence.
            assets = catalogEpisode.assets.filter(
              (path) => path !== catalogEpisode.content?.url,
            );
          }
          const paths = [
            ...new Set([...assets, ...(directFiles ?? [])]),
          ].filter((url) => !inventory.has(url) || allowed?.has(url));
          const queued = new Set(paths);
          let filesDone = 0;
          let hasMovie = Object.keys(initialProgram?.videos ?? {}).length > 0;
          let hasGenderMovie = Object.values(initialProgram?.videos ?? {}).some(
            (movie) => movie.female,
          );
          let lastProgressAt = 0;
          const inFlightProgress = new Map<
            string,
            { received: number; length: number }
          >();
          const publishTransfer = (force = false) => {
            if (directFiles) return;
            const now = performance.now();
            if (!force && now - lastProgressAt < 100) return;
            lastProgressAt = now;
            let activeReceived = 0;
            let activeLength = 0;
            for (const item of inFlightProgress.values()) {
              activeReceived += item.received;
              activeLength += item.length;
            }
            setTransfers((old) => ({
              ...old,
              [episode.id]: {
                episodeId: episode.id,
                status: 'downloading',
                bytes: bytes + activeReceived,
                total: total + activeLength,
                filesDone,
                filesTotal: paths.length,
                fileProgress:
                  activeLength > 0
                    ? Math.min(activeReceived / activeLength, 1)
                    : 0,
              },
            }));
          };
          const processAssetPath = async (
            path: string,
            assetSignal: AbortSignal,
          ) => {
            assetSignal.throwIfAborted();
            const size = await downloadAsset(
              cache,
              path,
              assetSignal,
              (received, length) => {
                if (directFiles) return;
                inFlightProgress.set(path, { received, length });
                publishTransfer(received === length);
              },
            );
            inFlightProgress.delete(path);
            bytes += size;
            total += size;
            filesDone++;
            if (path === episode.content?.sceneUrl) {
              const response = await cache.match(path);
              const program = await response?.json();
              if (episode.content?.format === 'ba-text-v1') {
                const dynamicBa = isDynamicBa(episode);
                if (
                  program?.version !== 1 ||
                  program.id !== episode.id ||
                  !Array.isArray(program.assets?.files) ||
                  program.assets.files.some(
                    (f: { url?: unknown }) =>
                      typeof f.url !== 'string' ||
                      (!dynamicBa && !episode.assets.includes(f.url)),
                  )
                )
                  throw new Error(
                    'This BA scene has an invalid asset inventory. Reimport it before downloading.',
                  );
                return;
              }
              if (
                program?.version !== 1 ||
                program.id !== episode.id ||
                !Array.isArray(program.files)
              )
                throw new Error(
                  'This chapter has an invalid scene package. Reimport it before downloading.',
                );
              hasMovie = Object.keys(program.videos ?? {}).length > 0;
              hasGenderMovie = Object.values(program.videos ?? {}).some(
                (movie: any) => movie.female,
              );
              const selected = new Set(
                selectedSceneFiles(program, voice, gender),
              );
              for (const file of program.files) {
                if (
                  typeof file.url !== 'string' ||
                  !file.url.startsWith('/') ||
                  file.url.startsWith('//')
                )
                  throw new Error(
                    'The scene package contains an invalid media path.',
                  );
                if (selected.has(file.url) && !queued.has(file.url)) {
                  queued.add(file.url);
                  paths.push(file.url);
                }
              }
            }
            publishTransfer(true);
          };

          const sceneUrl = episode.content?.sceneUrl;
          if (!directBa && sceneUrl && queued.has(sceneUrl)) {
            await processAssetPath(sceneUrl, controller.signal);
          }
          const remaining = directBa
            ? []
            : paths.filter((path) => path !== sceneUrl);
          const failure = new AbortController();
          const combinedSignal = AbortSignal.any([
            controller.signal,
            failure.signal,
          ]);
          const concurrency = directFiles ? 16 : MEDIA_DOWNLOAD_CONCURRENCY;
          let cursor = 0;
          const workerResults = await Promise.allSettled(
            Array.from(
              { length: Math.min(concurrency, remaining.length) },
              async () => {
                while (cursor < remaining.length) {
                  const nextPath = remaining[cursor++];
                  combinedSignal.throwIfAborted();
                  try {
                    await processAssetPath(nextPath, combinedSignal);
                  } catch (error) {
                    if (!combinedSignal.aborted) failure.abort(error);
                    throw error;
                  }
                }
              },
            ),
          );
          controller.signal.throwIfAborted();
          if (failure.signal.aborted) throw failure.signal.reason;
          for (const res of workerResults)
            if (res.status === 'rejected') throw res.reason;
          controller.signal.throwIfAborted();
          if (
            episode.content?.format === 'ba-text-v1' &&
            episode.content.sceneUrl
          ) {
            setTransfers((old) => ({
              ...old,
              [episode.id]: {
                ...old[episode.id],
                message: 'Checking story integrity',
                fraction: 0.99,
              },
            }));
            baIntegrity = 'verified';
            bytes = total = await verifyBaReader(
              cache,
              episodeById(catalogEpisode.id) ?? catalogEpisode,
              paths,
              controller.signal,
              (warnings) => {
                if (warnings.length) baIntegrity = 'warning';
              },
            );
            controller.signal.throwIfAborted();
          }
          const compactInventory =
            episode.game === 'pjsk' && !!episode.acquisition;
          const installationPaths = compactInventory
            ? await savePjskInventory(cache, episode.id, paths)
            : paths;
          controller.signal.throwIfAborted();
          await new Promise<void>((resolve) =>
            setData((old) => {
              const next: AppData = {
                ...old,
                installed: { ...old.installed, [episode.id]: true },
                installations: {
                  ...old.installations,
                  [episode.id]: {
                    ...(baIntegrity ? { baIntegrity } : {}),
                    files: [
                      ...new Set([
                        ...(compactInventory ||
                        isBaImport(catalogEpisode) ||
                        !old.installed[episode.id]
                          ? []
                          : (old.installations?.[episode.id]?.files ?? [])),
                        ...installationPaths,
                      ]),
                    ],
                    voices: hasMovie
                      ? [
                          ...new Set([
                            ...(old.installed[episode.id]
                              ? (old.installations?.[episode.id]?.voices ?? [])
                              : []),
                            voice,
                          ]),
                        ]
                      : ['zh-CN', 'ja'],
                    variants: [
                      ...new Set([
                        ...(old.installed[episode.id]
                          ? (old.installations?.[episode.id]?.variants ?? [])
                          : []),
                        ...(hasGenderMovie
                          ? [gender]
                          : ['male', 'female']
                        ).flatMap((variant) =>
                          (hasMovie ? [voice] : ['zh-CN', 'ja']).map(
                            (language) => `${variant}:${language}`,
                          ),
                        ),
                      ]),
                    ],
                  },
                },
              };
              latestData.current = next;
              // Publish reachability before releasing the shared library lock.
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
              } catch {
                /* The regular persistence effect reports this. */
              }
              resolve();
              return next;
            }),
          );
          setTransfers((old) => ({
            ...old,
            [episode.id]: {
              episodeId: episode.id,
              status: 'complete',
              finishedAt: Date.now(),
              bytes,
              total,
            },
          }));
          notify(`“${episode.title}” is available on this device.`);
        } catch (error) {
          const canceled = controller.signal.aborted;
          const errorText =
            error instanceof Error ? error.message : 'Download failed.';
          const maintenance = /scheduled maintenance/i.test(errorText);
          setTransfers((old) => ({
            ...old,
            [episode.id]: {
              episodeId: episode.id,
              status: canceled ? 'canceled' : 'failed',
              finishedAt: Date.now(),
              bytes,
              total,
              message:
                error instanceof PjskSourceChangedError
                  ? 'Source file changed'
                  : maintenance
                    ? 'Server maintenance'
                    : undefined,
              error: errorText,
            },
          }));
          if (!canceled) {
            notify(`“${episode.title}” download failed: ${errorText}`);
          }
        } finally {
          releaseLibrary();
          controllers.delete(episode.id);
        }
      })();
    },
    [notify, navigate, localLibrary],
  );
  const attemptedRepairs = useRef(new Set<string>());
  useEffect(() => {
    if (!window.onlystoryDesktop) return;
    const repair = () => {
      if (navigator.onLine === false) return;
      for (const [id, installation] of Object.entries(
        data.installations ?? {},
      )) {
        if (
          !installation.repairPending ||
          data.installed[id] ||
          controllers.has(id) ||
          attemptedRepairs.current.has(id)
        )
          continue;
        const episode = episodeById(id);
        if (!episode || !canRepairBa(episode)) continue;
        attemptedRepairs.current.add(id);
        download(episode);
      }
    };
    repair();
    window.addEventListener('online', repair);
    return () => window.removeEventListener('online', repair);
  }, [data.installations, data.installed, download, userCatalog]);
  const cancel = useCallback((id: string) => {
    controllers.get(id)?.abort();
    setData((old) => {
      const item = old.installations?.[id];
      if (!item?.repairPending) return old;
      return {
        ...old,
        installations: {
          ...old.installations,
          [id]: { ...item, repairPending: false },
        },
      };
    });
  }, []);
  const remove = useCallback(
    (input: Episode | Episode[]) => {
      const items = Array.isArray(input) ? input : [input];
      const snapshot = latestData.current;
      for (const episode of items) controllers.get(episode.id)?.abort();
      void (async () => {
        const cache = await caches.open(CACHE_NAME);
        const removal = await withMediaLock(
          'onlystory:media-library',
          undefined,
          () =>
            retainRemovedMedia(
              cache,
              snapshot,
              items.map((episode) => episode.id),
            ),
          'shared',
        );
        setData((old) => ({
          ...old,
          installed: {
            ...old.installed,
            ...Object.fromEntries(items.map((episode) => [episode.id, false])),
          },
        }));
        const action = {
          label: 'Undo',
          run: () => {
            void withMediaLock(
              'onlystory:media-library',
              undefined,
              async () => {
                if (!(await cancelRemoval(cache, removal))) {
                  notify(
                    'Undo has expired. Download the story again to restore it.',
                  );
                  return;
                }
                await new Promise<void>((resolve) =>
                  setData((old) => {
                    const next = restoreRemovedInstallations(
                      old,
                      snapshot,
                      items.map((episode) => episode.id),
                    );
                    latestData.current = next;
                    try {
                      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
                    } catch {
                      /* Reported by persistence. */
                    }
                    resolve();
                    return next;
                  }),
                );
              },
            );
          },
        };
        notify(
          items.length === 1
            ? 'Episode removed. Your progress and bookmarks are kept.'
            : `${items.length} episodes removed. Your progress and bookmarks are kept.`,
          action,
        );
        window.setTimeout(
          () =>
            setNotice((current) =>
              current?.action === action
                ? { message: current.message }
                : current,
            ),
          REMOVAL_RETENTION_MS,
        );
      })().catch(() =>
        notify(
          'The download could not be removed. Retry after checking browser storage.',
        ),
      );
    },
    [notify],
  );
  const removeDiscovered = useCallback(
    async (
      target: { episodeIds: string[] } | { game: GameId; collectionId: string },
    ) => {
      const idsToRemove =
        'episodeIds' in target
          ? target.episodeIds
          : getUserCatalogSnapshot()
              .episodes.filter(
                (ep) =>
                  ep.game === target.game &&
                  (ep.collectionId ?? ep.story) === target.collectionId,
              )
              .map((ep) => ep.id);
      const removeSet = new Set(idsToRemove);
      for (const id of idsToRemove) controllers.get(id)?.abort();
      const keepUrls = new Set<string>();
      for (const [id, inst] of Object.entries(
        latestData.current.installations ?? {},
      )) {
        if (removeSet.has(id) || !latestData.current.installed[id]) continue;
        for (const url of inst.files) keepUrls.add(url);
      }
      const result =
        'episodeIds' in target
          ? await removeUserEpisodes(target.episodeIds, { keepUrls })
          : await removeUserCollection(target.game, target.collectionId, {
              keepUrls,
            });
      if (result.removedIds.length) {
        setData((old) => {
          const installed = { ...old.installed };
          const installations = { ...old.installations };
          for (const id of result.removedIds) {
            delete installed[id];
            delete installations[id];
          }
          return { ...old, installed, installations };
        });
        notify(
          result.removedIds.length === 1
            ? 'Discovered story removed. Progress and bookmarks are kept.'
            : `${result.removedIds.length} discovered stories removed. Progress and bookmarks are kept.`,
        );
      }
    },
    [notify],
  );
  const importBackup = useCallback(
    async (file: File) => {
      if (file.size > 10_000_000)
        throw new Error(
          'This backup is too large. Choose a file smaller than 10 MB.',
        );
      const imported = parseData(JSON.parse(await file.text()));
      setData((old) =>
        mergeData(
          old,
          migrateContinuationProgress(
            imported,
            getUserCatalogSnapshot().episodes,
          ),
        ),
      );
      notify('Backup merged. Newer progress and device downloads were kept.');
    },
    [notify],
  );
  const exportBackup = useCallback(() => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'onlystory-backup.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [data]);
  const value = useMemo<Store>(
    () => ({
      data,
      setData,
      preferences,
      save,
      markRead,
      bookmark,
      notify,
      notice,
      dismiss: () => setNotice(null),
      transfers,
      download,
      cancel,
      remove,
      removeDiscovered,
      userCatalog,
      catalogSync,
      checkForCatalogUpdates,
      importBackup,
      exportBackup,
    }),
    [
      data,
      preferences,
      save,
      markRead,
      bookmark,
      notify,
      notice,
      transfers,
      download,
      cancel,
      remove,
      removeDiscovered,
      userCatalog,
      catalogSync,
      checkForCatalogUpdates,
      importBackup,
      exportBackup,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useStore() {
  const value = useContext(Context);
  if (!value) throw new Error('Onlystory needs its AppProvider.');
  return value;
}
export function usePlaybackPreferences() {
  const { data } = useStore();
  const location = useLocation();
  const game = location.pathname.split('/')[2] as GameId;
  return useMemo(
    () =>
      ['gfl2', 'gfl1', 'ba', 'pjsk'].includes(game)
        ? gamePreferences(data.preferences, game)
        : data.preferences,
    [data.preferences, game],
  );
}
