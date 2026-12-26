import type { CompilerDiagnostic, Episode, GameId } from '../model';
import type { CoverArt } from '../covers';

export const USER_CATALOG_DB = 'onlystory.user-catalog.v1';
export const USER_CATALOG_STORE = 'catalog';
export const USER_CATALOG_KEY = 'snapshot';
export const USER_CATALOG_STORAGE_KEY = 'onlystory.user-catalog.v1';

export interface GameSyncState {
  lastSyncedAt: string;
  version?: string;
  catalogUrl?: string;
  discoveredCount: number;
  schemaVersion?: string;
  resourceBaseUrl?: string;
  tableCatalogUrl?: string;
  region?: 'jp' | 'gl';
  mediaCatalogUrl?: string;
  bundleCatalogUrl?: string;
}

export interface PjskLiveRecipe {
  kind: 'pjsk-live';
  episodeId: string;
  region: 'cn' | 'jp' | 'en' | 'tc' | 'kr';
  mediaRegion: 'jp' | 'cn' | 'en' | 'tc' | 'kr';
  storyKind: 'event' | 'unit';
  collection: string;
  bundle: string;
  scenarioId: string;
  scenarioUrl: string;
  title: string;
  episodeNo: number;
  chapterNo?: number | null;
  programUrl: string;
  textUrl: string;
}

export interface BaLiveRecipe {
  kind: 'ba-live' | 'ba-local';
  episodeId: string;
  group: number;
  region: 'jp' | 'gl';
  gameVersion?: string;
  resourceBaseUrl?: string;
  mediaCatalogUrl?: string;
  bundleCatalogUrl?: string;
  excelDbUrl?: string;
  excelDbBytes?: number;
  excelDbCrc?: string;
  schemaVersion?: string;
  contentUrl: string;
  sceneUrl: string;
  /** Optional cached source rows and character table for local-folder or live discovery. */
  cachedSource?: {
    GroupId: number;
    content: Record<string, unknown>[];
  };
  cachedCharacters?: {
    DataList: Record<string, unknown>[];
  };
  cachedTables?: {
    backgrounds?: Record<string, unknown>[];
    bgm?: Record<string, unknown>[];
    transitions?: Record<string, unknown>[];
  };
}

export interface Gfl1LiveRecipe {
  kind: 'gfl1-live';
  episodeId: string;
  script: string;
  rawPath?: string;
  contentUrl: string;
}

export type DynamicRecipeRecord =
  PjskLiveRecipe | BaLiveRecipe | Gfl1LiveRecipe;

export interface UserCatalogSnapshot {
  version: 1;
  episodes: Episode[];
  covers: Record<string, CoverArt>;
  recipes: Record<string, DynamicRecipeRecord>;
  syncState: Partial<Record<GameId, GameSyncState>>;
}

const emptySnapshot = (): UserCatalogSnapshot => ({
  version: 1,
  episodes: [],
  covers: {},
  recipes: {},
  syncState: {},
});

let snapshot: UserCatalogSnapshot = readLocalFallback() ?? emptySnapshot();
let revision = 0;
let hydrated = false;
let hydratingPromise: Promise<UserCatalogSnapshot> | null = null;
let persistedSourceParts: number | null = null;
const listeners = new Set<() => void>();

function diagnosticsEqual(
  a: CompilerDiagnostic[] | undefined,
  b: CompilerDiagnostic[] | undefined,
): boolean {
  const left = a?.length ? a : undefined;
  const right = b?.length ? b : undefined;
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (
      left[i].code !== right[i].code ||
      left[i].detail !== right[i].detail ||
      left[i].row !== right[i].row
    )
      return false;
  }
  return true;
}

function notifyListeners() {
  revision++;
  for (const listener of listeners) listener();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSnapshot(input: unknown): UserCatalogSnapshot {
  if (!isRecord(input) || input.version !== 1) return emptySnapshot();
  const episodes = Array.isArray(input.episodes)
    ? (input.episodes as Episode[])
        .filter(
          (e) => isRecord(e) && typeof e.id === 'string' && e.id.length > 0,
        )
        .map((e) => ({
          ...e,
          userDiscovered: true,
          ...(e.dynamicSource?.kind === 'gfl1-live' && !e.entryNodeId
            ? { entryNodeId: `${e.id.replace(/^gfl1-/, '')}:1` }
            : {}),
        }))
    : [];
  const covers = isRecord(input.covers)
    ? (input.covers as Record<string, CoverArt>)
    : {};
  const recipes = isRecord(input.recipes)
    ? (input.recipes as Record<string, DynamicRecipeRecord>)
    : {};
  // Older Global discoveries pointed at JP cache keys. Separate them before
  // the next import so installing either region cannot overwrite the other.
  for (const episode of episodes) {
    if (
      episode.acquisition !== 'ba-live-v1' ||
      !episode.id.startsWith('ba-gl-') ||
      !episode.content?.url?.startsWith('/private/ba-live/')
    )
      continue;
    const regional = (url: string) =>
      url?.replace('/private/ba-live/', '/private/ba-gl/');
    const content = episode.content;
    episode.content = {
      ...content,
      url: regional(content.url),
      sceneUrl: content.sceneUrl && regional(content.sceneUrl),
    };
    episode.assets = (episode.assets ?? []).map(regional);
    const recipe = recipes[episode.id];
    if (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local') {
      recipe.contentUrl = regional(recipe.contentUrl);
      recipe.sceneUrl = regional(recipe.sceneUrl);
    }
  }
  const syncState = isRecord(input.syncState)
    ? (input.syncState as Partial<Record<GameId, GameSyncState>>)
    : {};
  return {
    version: 1,
    episodes,
    covers,
    recipes,
    syncState,
  };
}

function readLocalFallback(): UserCatalogSnapshot | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(USER_CATALOG_STORAGE_KEY);
    if (!raw) return null;
    return normalizeSnapshot(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeLocalFallback(value: UserCatalogSnapshot) {
  try {
    if (typeof localStorage === 'undefined') return;
    // Strip heavy cached tables from localStorage fallback to avoid 5 MB quota blowups;
    // full recipes live in IndexedDB when available.
    const slimRecipes: Record<string, DynamicRecipeRecord> = {};
    for (const [id, recipe] of Object.entries(value.recipes)) {
      if (recipe.kind === 'pjsk-live' || recipe.kind === 'gfl1-live') {
        slimRecipes[id] = recipe;
      } else {
        const { cachedSource, cachedCharacters, cachedTables, ...rest } =
          recipe;
        void cachedSource;
        void cachedCharacters;
        void cachedTables;
        slimRecipes[id] = rest;
      }
    }
    localStorage.setItem(
      USER_CATALOG_STORAGE_KEY,
      JSON.stringify({ ...value, recipes: slimRecipes }),
    );
  } catch {
    // Ignore storage quota / disabled localStorage errors; IDB or memory stays active.
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(USER_CATALOG_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(USER_CATALOG_STORE)) {
          db.createObjectStore(USER_CATALOG_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdb(): Promise<UserCatalogSnapshot | null> {
  const db = await openIdb();
  if (!db) return null;
  try {
    return await new Promise<UserCatalogSnapshot | null>((resolve) => {
      try {
        const tx = db.transaction(USER_CATALOG_STORE, 'readonly');
        const store = tx.objectStore(USER_CATALOG_STORE);
        const req = store.get(USER_CATALOG_KEY);
        let loaded: UserCatalogSnapshot | null = null;
        req.onsuccess = () => {
          if (!req.result) return;
          loaded = normalizeSnapshot(req.result);
          const partCount = req.result.sourceParts ?? 0;
          persistedSourceParts = partCount;
          // Older snapshots already contain the source rows inline.
          for (let part = 0; part < partCount; part++) {
            const read = store.get(['ba-source', part]);
            read.onsuccess = () => {
              for (const [id, source] of read.result ?? []) {
                const recipe = loaded?.recipes[id];
                if (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local')
                  recipe.cachedSource = source;
              }
            };
          }
        };
        tx.oncomplete = () => resolve(loaded);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } finally {
    db.close();
  }
}

async function writeIdb(
  value: UserCatalogSnapshot,
  writeSources = true,
): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  const mustWriteSources = writeSources || persistedSourceParts === null;
  try {
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(USER_CATALOG_STORE, 'readwrite');
      try {
        // A full Global catalog exceeds Chromium's per-record limit. Keep
        // shared character tables together and partition only the story rows.
        const store = tx.objectStore(USER_CATALOG_STORE);
        const recipes = { ...value.recipes };
        const sources: [string, BaLiveRecipe['cachedSource']][] = [];
        for (const [id, recipe] of Object.entries(recipes)) {
          if (
            (recipe.kind === 'ba-live' || recipe.kind === 'ba-local') &&
            recipe.cachedSource
          ) {
            if (mustWriteSources) sources.push([id, recipe.cachedSource]);
            recipes[id] = { ...recipe, cachedSource: undefined };
          }
        }
        let sourceParts = persistedSourceParts ?? 0;
        if (mustWriteSources) {
          store.delete(
            IDBKeyRange.bound(['ba-source', 0], ['ba-source', Infinity]),
          );
          sourceParts = 0;
          const batchSize = 128;
          for (let start = 0; start < sources.length; start += batchSize)
            store.put(sources.slice(start, start + batchSize), [
              'ba-source',
              sourceParts++,
            ]);
        }
        store.put({ ...value, recipes, sourceParts }, USER_CATALOG_KEY);
        tx.oncomplete = () => {
          persistedSourceParts = sourceParts;
          resolve(true);
        };
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        tx.abort();
        resolve(false);
      }
    });
  } finally {
    db.close();
  }
}

async function persistSnapshot(
  next: UserCatalogSnapshot,
  options: { writeSources?: boolean } = {},
): Promise<void> {
  snapshot = next;
  notifyListeners();
  writeLocalFallback(next);
  await writeIdb(next, options.writeSources ?? true);
}

export function subscribeUserCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getUserCatalogSnapshot(): UserCatalogSnapshot {
  return snapshot;
}

export function getUserCatalogRevision(): number {
  return revision;
}

export async function hydrateUserCatalog(): Promise<UserCatalogSnapshot> {
  if (hydrated) return snapshot;
  if (hydratingPromise) return hydratingPromise;
  hydratingPromise = (async () => {
    const idbData = await readIdb();
    const localData = readLocalFallback();
    const loaded = idbData ?? localData;
    hydrated = true;
    if (loaded) {
      // Merge anything added in-memory before hydration finished
      const mergedEpisodes = new Map<string, Episode>();
      for (const ep of loaded.episodes) mergedEpisodes.set(ep.id, ep);
      for (const ep of snapshot.episodes) mergedEpisodes.set(ep.id, ep);
      const merged: UserCatalogSnapshot = {
        version: 1,
        episodes: [...mergedEpisodes.values()],
        covers: { ...loaded.covers, ...snapshot.covers },
        // The localStorage fallback deliberately omits BA source rows.
        // Hydrate those from IndexedDB without dropping in-flight additions.
        recipes: { ...snapshot.recipes, ...loaded.recipes },
        syncState: { ...loaded.syncState, ...snapshot.syncState },
      };
      snapshot = merged;
      notifyListeners();
    }
    return snapshot;
  })().finally(() => {
    hydratingPromise = null;
  });
  return hydratingPromise;
}

/**
 * Merge built-in episodes with user-discovered episodes, deduplicating by episode.id.
 * Built-in episodes always take precedence so static curated metadata is preserved.
 */
export function mergeEpisodesWithUserCatalog(
  builtIn: readonly Episode[],
  userEpisodes: readonly Episode[] = snapshot.episodes,
): Episode[] {
  if (!userEpisodes.length) return [...builtIn];
  const seen = new Set(builtIn.map((episode) => episode.id));
  const extras: Episode[] = [];
  for (const episode of userEpisodes) {
    if (seen.has(episode.id)) continue;
    seen.add(episode.id);
    extras.push(
      episode.userDiscovered ? episode : { ...episode, userDiscovered: true },
    );
  }
  return extras.length ? [...builtIn, ...extras] : [...builtIn];
}

export interface UpsertUserCatalogInput {
  episodes?: Episode[];
  covers?: Record<string, CoverArt>;
  recipes?: Record<string, DynamicRecipeRecord>;
  syncState?: Partial<Record<GameId, GameSyncState>>;
  /** Built-in IDs that should be skipped to prevent overriding bundled entries. */
  builtInIds?: ReadonlySet<string>;
}

export async function upsertUserCatalog(
  input: UpsertUserCatalogInput,
): Promise<{ added: number; updated: number; snapshot: UserCatalogSnapshot }> {
  const byId = new Map(snapshot.episodes.map((ep) => [ep.id, ep]));
  let added = 0;
  let updated = 0;
  for (const raw of input.episodes ?? []) {
    if (input.builtInIds?.has(raw.id)) continue;
    const ep: Episode = { ...raw, userDiscovered: true };
    if (byId.has(ep.id)) updated++;
    else added++;
    byId.set(ep.id, ep);
  }
  const nextRecipes = { ...snapshot.recipes };
  let baSourcesChanged = false;
  for (const [id, recipe] of Object.entries(input.recipes ?? {})) {
    if (input.builtInIds?.has(id)) continue;
    if (recipe.kind === 'ba-live' || recipe.kind === 'ba-local')
      baSourcesChanged = true;
    nextRecipes[id] = recipe;
  }
  const next: UserCatalogSnapshot = {
    version: 1,
    episodes: [...byId.values()],
    covers: { ...snapshot.covers, ...(input.covers ?? {}) },
    recipes: nextRecipes,
    syncState: { ...snapshot.syncState, ...(input.syncState ?? {}) },
  };
  await persistSnapshot(next, { writeSources: baSourcesChanged });
  return { added, updated, snapshot: next };
}

export async function setGameSyncState(
  game: GameId,
  state: GameSyncState,
): Promise<UserCatalogSnapshot> {
  const next: UserCatalogSnapshot = {
    ...snapshot,
    syncState: {
      ...snapshot.syncState,
      [game]: state,
    },
  };
  await persistSnapshot(next, { writeSources: false });
  return next;
}

export async function updateEpisodeDiagnostics(
  episodeId: string,
  diagnostics: CompilerDiagnostic[],
): Promise<void> {
  const idx = snapshot.episodes.findIndex((ep) => ep.id === episodeId);
  if (idx < 0) return;
  const current = snapshot.episodes[idx];
  const nextDiagnostics = diagnostics.length ? diagnostics : undefined;
  if (
    current.dynamicSource &&
    diagnosticsEqual(current.dynamicSource.diagnostics, nextDiagnostics)
  )
    return;
  const updated: Episode = {
    ...current,
    dynamicSource: {
      kind:
        current.dynamicSource?.kind ??
        (current.game === 'ba' ? 'ba-live' : 'pjsk-live'),
      discoveredAt:
        current.dynamicSource?.discoveredAt ?? new Date().toISOString(),
      ...current.dynamicSource,
      diagnostics: nextDiagnostics,
    },
  };
  const episodes = [...snapshot.episodes];
  episodes[idx] = updated;
  await persistSnapshot({ ...snapshot, episodes }, { writeSources: false });
}

export function getDynamicRecipe(
  episodeId: string,
): DynamicRecipeRecord | undefined {
  return snapshot.recipes[episodeId];
}

export function getUserCover(
  game: string,
  collectionId: string,
): CoverArt | undefined {
  return snapshot.covers[`${game}:${collectionId}`];
}

async function cleanupCachedAssets(
  removedEpisodes: Episode[],
  removedRecipes: DynamicRecipeRecord[],
  keepUrls: ReadonlySet<string>,
): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  const urls = new Set<string>();
  for (const ep of removedEpisodes) {
    for (const asset of ep.assets) urls.add(asset);
    if (ep.content?.url) urls.add(ep.content.url);
    if (ep.content?.sceneUrl) urls.add(ep.content.sceneUrl);
    const payloadUrl = (ep.renderer?.payload as { url?: string } | null)?.url;
    if (typeof payloadUrl === 'string') urls.add(payloadUrl);
  }
  for (const recipe of removedRecipes) {
    if (recipe.kind === 'pjsk-live') {
      urls.add(recipe.programUrl);
      urls.add(recipe.textUrl);
    } else if (recipe.kind === 'gfl1-live') {
      urls.add(recipe.contentUrl);
    } else {
      urls.add(recipe.contentUrl);
      urls.add(recipe.sceneUrl);
    }
  }
  let deleted = 0;
  try {
    const media = await caches.open('onlystory.media.v1');
    for (const url of urls) {
      if (keepUrls.has(url)) continue;
      if (await media.delete(url)) deleted++;
    }
  } catch {
    // Ignore cache cleanup errors when Cache API is unavailable.
  }
  return deleted;
}

export interface RemoveUserEpisodesOptions {
  cleanupCache?: boolean;
  /** Asset URLs referenced by remaining installed episodes that must not be evicted. */
  keepUrls?: ReadonlySet<string>;
}

export async function removeUserEpisodes(
  episodeIds: readonly string[],
  options: RemoveUserEpisodesOptions = {},
): Promise<{ removedIds: string[]; deletedCacheEntries: number }> {
  const removeSet = new Set(episodeIds);
  const removedEpisodes = snapshot.episodes.filter((ep) =>
    removeSet.has(ep.id),
  );
  if (!removedEpisodes.length)
    return { removedIds: [], deletedCacheEntries: 0 };

  const remainingEpisodes = snapshot.episodes.filter(
    (ep) => !removeSet.has(ep.id),
  );
  const removedRecipes: DynamicRecipeRecord[] = [];
  const nextRecipes = { ...snapshot.recipes };
  for (const id of removeSet) {
    if (nextRecipes[id]) {
      removedRecipes.push(nextRecipes[id]);
      delete nextRecipes[id];
    }
  }

  // Drop covers for collections that have no remaining discovered episodes
  const activeCollections = new Set(
    remainingEpisodes.map((ep) => `${ep.game}:${ep.collectionId ?? ep.story}`),
  );
  const nextCovers: Record<string, CoverArt> = {};
  for (const [key, cover] of Object.entries(snapshot.covers)) {
    if (activeCollections.has(key)) nextCovers[key] = cover;
  }

  // Build keep set including remaining dynamic episodes' assets
  const keepUrls = new Set(options.keepUrls ?? []);
  for (const ep of remainingEpisodes) {
    for (const asset of ep.assets) keepUrls.add(asset);
    if (ep.content?.url) keepUrls.add(ep.content.url);
    if (ep.content?.sceneUrl) keepUrls.add(ep.content.sceneUrl);
  }

  const baSourcesChanged = removedRecipes.some(
    (r) => r.kind === 'ba-live' || r.kind === 'ba-local',
  );
  await persistSnapshot(
    {
      ...snapshot,
      episodes: remainingEpisodes,
      covers: nextCovers,
      recipes: nextRecipes,
    },
    { writeSources: baSourcesChanged },
  );

  const deletedCacheEntries =
    options.cleanupCache === false
      ? 0
      : await cleanupCachedAssets(removedEpisodes, removedRecipes, keepUrls);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('onlystory:storage-changed'));
  }

  return {
    removedIds: removedEpisodes.map((ep) => ep.id),
    deletedCacheEntries,
  };
}

export async function removeUserCollection(
  game: GameId,
  collectionId: string,
  options: RemoveUserEpisodesOptions = {},
): Promise<{ removedIds: string[]; deletedCacheEntries: number }> {
  const ids = snapshot.episodes
    .filter(
      (ep) =>
        ep.game === game && (ep.collectionId ?? ep.story) === collectionId,
    )
    .map((ep) => ep.id);
  return removeUserEpisodes(ids, options);
}

export async function clearUserCatalog(
  options: RemoveUserEpisodesOptions = {},
): Promise<{ removedIds: string[]; deletedCacheEntries: number }> {
  const ids = snapshot.episodes.map((ep) => ep.id);
  const result = await removeUserEpisodes(ids, options);
  await persistSnapshot(emptySnapshot());
  return result;
}

export async function resetUserCatalogForTests(): Promise<void> {
  snapshot = emptySnapshot();
  hydrated = false;
  hydratingPromise = null;
  persistedSourceParts = null;
  notifyListeners();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(USER_CATALOG_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
  if (typeof indexedDB !== 'undefined') {
    try {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(USER_CATALOG_DB);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    } catch {
      // Ignore
    }
  }
}
