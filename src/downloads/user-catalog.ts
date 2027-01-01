import { openMediaCache } from '../media-cache.mjs';
import type { BaChinese } from '../../scripts/ba-localization.mjs';
import type { BaCutsceneCaption } from '../playback/ba/cutscene';
import { joinEventChapters, removeEmptyBaGroups } from './ba-event-chapters';
import type { CompilerDiagnostic, Episode, GameId } from '../model';
import type { CoverArt } from '../covers';

export const USER_CATALOG_DB = 'onlystory.user-catalog.v1';
export const USER_CATALOG_STORE = 'catalog';
export const USER_CATALOG_KEY = 'snapshot';
export const USER_CATALOG_STORAGE_KEY = 'onlystory.user-catalog.v1';

export interface GameSyncState {
  lastSyncedAt: string;
  version?: string;
  /** GFL1's data version is opaque. The bundle release is ordered. */
  gfl1BundleVersion?: string;
  catalogUrl?: string;
  discoveredCount: number;
  englishCatalog?: string;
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
  chineseChecked?: string;
  englishVerified?: boolean;
  englishCharacters?: { DataList: Record<string, unknown>[] };
  /** Optional cached source rows and character table for local-folder or live discovery. */
  cachedSource?: {
    GroupId: number;
    // Verified translation data travels with the partitioned JP rows in IndexedDB.
    englishText?: string[];
    chinese?: BaChinese;
    content: Record<string, unknown>[];
  };
  cachedCharacters?: {
    DataList: Record<string, unknown>[];
  };
  cachedTables?: {
    cutsceneCaptions?: BaCutsceneCaption[];
    videos?: Record<string, unknown>[];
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
// Publish the header for browsing without ever using it as the basis of a
// full write. Event joins and language checks still need the complete rows.
let preview: UserCatalogSnapshot | null = null;
let previewPromise: Promise<UserCatalogSnapshot> | null = null;
let hydratingPromise: Promise<UserCatalogSnapshot> | null = null;
const listeners = new Set<() => void>();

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

// Replay metadata edits on each store's latest header so a stale tab cannot
// discard other discoveries or pair its recipes with another tab's source rows.
type MetadataEdit = (current: UserCatalogSnapshot) => UserCatalogSnapshot;
type PendingEdits = MetadataEdit[] | null;

// Keep pending changes until the latest transaction commits. A failed or
// overlapping full write requires retrying the entire in-memory snapshot.
let pendingEdits: PendingEdits = [];
// localStorage can keep accepting edits even if IndexedDB is disabled.
let pendingLocal: PendingEdits = [];

function writeLocalFallback(value: UserCatalogSnapshot, changes: PendingEdits) {
  try {
    if (typeof localStorage === 'undefined') {
      pendingLocal = null;
      return;
    }
    // Another tab may have discovered stories since this tab hydrated.
    if (changes) {
      const current = readLocalFallback();
      if (current)
        value = changes.reduce((stored, edit) => edit(stored), current);
    }
    // Strip heavy cached tables from localStorage fallback to avoid 5 MB quota blowups;
    // full recipes live in IndexedDB when available.
    const slimRecipes: Record<string, DynamicRecipeRecord> = {};
    for (const [id, recipe] of Object.entries(value.recipes)) {
      if (recipe.kind === 'pjsk-live' || recipe.kind === 'gfl1-live') {
        slimRecipes[id] = recipe;
      } else {
        const {
          cachedSource,
          cachedCharacters,
          englishCharacters,
          cachedTables,
          ...rest
        } = recipe;
        void cachedSource;
        void cachedCharacters;
        void englishCharacters;
        void cachedTables;
        slimRecipes[id] = rest;
      }
    }
    localStorage.setItem(
      USER_CATALOG_STORAGE_KEY,
      JSON.stringify({ ...value, recipes: slimRecipes }),
    );
    pendingLocal = [];
  } catch {
    pendingLocal = null;
    // Ignore storage quota / disabled localStorage errors; IDB or memory stays active.
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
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

// A quota failure can leave discoveries in just one of the two stores.
function hasAdditions(value: UserCatalogSnapshot, stored: UserCatalogSnapshot) {
  const ids = new Set(stored.episodes.map((episode) => episode.id));
  return (
    value.episodes.some((episode) => !ids.has(episode.id)) ||
    Object.keys(value.recipes).some((id) => !stored.recipes[id]) ||
    Object.keys(value.covers).some((id) => !stored.covers[id]) ||
    Object.entries(value.syncState).some(
      ([game, state]) =>
        state?.lastSyncedAt !== stored.syncState[game as GameId]?.lastSyncedAt,
    )
  );
}

async function readIdb(
  metadataOnly = false,
): Promise<UserCatalogSnapshot | null> {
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
          const partCount = metadataOnly ? 0 : (req.result.sourceParts ?? 0);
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
        tx.oncomplete = () => {
          if (loaded && !metadataOnly) {
            if (hasAdditions(snapshot, loaded)) pendingEdits = null;
            if (hasAdditions(loaded, snapshot)) pendingLocal = null;
          }
          resolve(loaded);
        };
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } finally {
    db.close();
  }
}

const sourceRange = () =>
  IDBKeyRange.bound(['ba-source', 0], ['ba-source', Infinity]);

function putSnapshot(store: IDBObjectStore, value: UserCatalogSnapshot) {
  // A full Global catalog exceeds Chromium's per-record limit. Keep
  // shared character tables together and partition only the story rows.
  const recipes = { ...value.recipes };
  const sources: [string, BaLiveRecipe['cachedSource']][] = [];
  for (const [id, recipe] of Object.entries(recipes)) {
    if (
      (recipe.kind === 'ba-live' || recipe.kind === 'ba-local') &&
      recipe.cachedSource
    ) {
      sources.push([id, recipe.cachedSource]);
      recipes[id] = { ...recipe, cachedSource: undefined };
    }
  }
  store.delete(sourceRange());
  let sourceParts = 0;
  const batchSize = 128;
  for (let start = 0; start < sources.length; start += batchSize)
    store.put(sources.slice(start, start + batchSize), [
      'ba-source',
      sourceParts++,
    ]);
  store.put({ ...value, recipes, sourceParts }, USER_CATALOG_KEY);
}

// Recover missing batches from matching in-memory recipes when possible.
// Surviving batches in the store take precedence.
function repartitionSources(
  store: IDBObjectStore,
  current: UserCatalogSnapshot,
  value: UserCatalogSnapshot,
) {
  for (const [id, recipe] of Object.entries(current.recipes)) {
    const known = value.recipes[id];
    if (
      (recipe.kind === 'ba-live' || recipe.kind === 'ba-local') &&
      known?.kind === recipe.kind &&
      known.gameVersion === recipe.gameVersion &&
      known.group === recipe.group &&
      known.region === recipe.region
    )
      recipe.cachedSource ??= known.cachedSource;
  }
  const rows = store.openCursor(sourceRange());
  rows.onsuccess = () => {
    const cursor = rows.result;
    if (!cursor) {
      try {
        putSnapshot(store, current);
      } catch {
        store.transaction.abort();
      }
      return;
    }
    for (const [id, source] of cursor.value) {
      const recipe = current.recipes[id];
      if (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local')
        recipe.cachedSource = source;
    }
    cursor.continue();
  };
}

function putMetadata(
  store: IDBObjectStore,
  value: UserCatalogSnapshot,
  changes: MetadataEdit[],
) {
  // Read and patch in the same transaction. A stale tab must not pair its
  // recipes with a newer tab's rows, or undo a sync for another game.
  const parts = store.getAllKeys(sourceRange());
  const header = store.get(USER_CATALOG_KEY);
  header.onsuccess = () => {
    try {
      const raw = header.result;
      if (raw?.version !== 1) return putSnapshot(store, value);
      const current = changes.reduce(
        (stored, edit) => edit(stored),
        normalizeSnapshot(raw),
      );
      const sourceParts = raw.sourceParts ?? 0;
      if (
        parts.result.length === sourceParts &&
        parts.result.every((key, i) => Array.isArray(key) && key[1] === i) &&
        !Object.values(current.recipes).some(
          (recipe) =>
            (recipe.kind === 'ba-live' || recipe.kind === 'ba-local') &&
            recipe.cachedSource,
        )
      ) {
        store.put({ ...current, sourceParts }, USER_CATALOG_KEY);
        return;
      }

      // Older catalogs store all sources inline.
      if (!sourceParts) putSnapshot(store, current);
      else repartitionSources(store, current, value);
    } catch {
      store.transaction.abort();
    }
  };
}

async function writeIdb(
  value: UserCatalogSnapshot,
  changes: PendingEdits,
): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(USER_CATALOG_STORE, 'readwrite');
      try {
        const store = tx.objectStore(USER_CATALOG_STORE);
        if (changes) putMetadata(store, value, changes);
        else putSnapshot(store, value);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        tx.abort();
        resolve(false);
      }
    });
  } catch {
    return false;
  } finally {
    db.close();
  }
}

async function persistSnapshot(
  next: UserCatalogSnapshot,
  edit?: MetadataEdit,
): Promise<void> {
  pendingEdits = edit && pendingEdits ? [...pendingEdits, edit] : null;
  pendingLocal = edit && pendingLocal ? [...pendingLocal, edit] : null;
  snapshot = next;
  notifyListeners();
  // A listener may already have published a newer snapshot.
  if (snapshot !== next) return;
  writeLocalFallback(next, pendingLocal);
  const saved = await writeIdb(next, pendingEdits);
  // Do not accumulate edits indefinitely if IndexedDB is unavailable.
  if (snapshot === next) pendingEdits = saved ? [] : null;
}

export function subscribeUserCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getUserCatalogSnapshot(): UserCatalogSnapshot {
  return preview ?? snapshot;
}

export function getUserCatalogRevision(): number {
  return revision;
}

// Browsing can start from the header. Delay source-heavy migrations until the
// UI has had a chance to paint, but finish them before sync or verification.
let startupHydration: Promise<UserCatalogSnapshot> | null = null;
export function hydrateStartupCatalog() {
  return (startupHydration ??= hydrateUserCatalog('metadata')
    .then(async () => {
      if (preview && !hydratingPromise)
        await new Promise<void>((resolve) => {
          if (typeof window.requestIdleCallback === 'function')
            window.requestIdleCallback(() => resolve(), { timeout: 1000 });
          else window.setTimeout(resolve, 0);
        });
      return hydrateUserCatalog();
    })
    .finally(() => {
      startupHydration = null;
    }));
}

export async function hydrateUserCatalog(
  mode: 'metadata' | 'full' = 'full',
): Promise<UserCatalogSnapshot> {
  if (hydrated) return snapshot;
  if (hydratingPromise) return hydratingPromise;
  if (mode === 'metadata') {
    if (preview) return preview;
    const initial = snapshot;
    previewPromise ??= readIdb(true)
      .then((header) => {
        if (header && !hydrated && !hydratingPromise && initial === snapshot) {
          preview = header;
          notifyListeners();
        }
        return getUserCatalogSnapshot();
      })
      .finally(() => {
        previewPromise = null;
      });
    return previewPromise;
  }
  hydratingPromise = (async () => {
    const idbData = await readIdb();
    const localData = readLocalFallback();
    const loaded = idbData ?? localData;
    if (loaded) {
      // Finish asynchronous checks before sampling the in-memory catalog.
      // Any additions made while the compiler loads must survive hydration.
      const skipped: string[] = [];
      await removeEmptyBaGroups(loaded.episodes, loaded.recipes, skipped);
      if (
        Object.values(loaded.recipes).some(
          (recipe) =>
            isBaRecipe(recipe) && recipe.region === 'gl' && recipe.cachedSource,
        )
      ) {
        const { setGlobalLanguages, attachJapanEnglish } =
          await import('./ba/live-english');
        await setGlobalLanguages(loaded.episodes, loaded.recipes);
        await attachJapanEnglish(loaded.episodes, loaded.recipes, loaded);
      }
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
      // The localStorage fallback can contain copies of the same empty cards.
      for (const id of skipped) {
        mergedEpisodes.delete(id);
        delete merged.recipes[id];
      }
      if (skipped.length) merged.episodes = [...mergedEpisodes.values()];
      // IndexedDB stores BA rows in separate records. Join only once all
      // parts have loaded, before exposing the catalog to the reader.
      const joined = joinEventChapters(merged.episodes, merged.recipes);
      if (skipped.length || joined !== merged.episodes) {
        merged.episodes = joined;
        if (merged.syncState.ba)
          merged.syncState.ba.discoveredCount = joined.filter(
            (e) => e.game === 'ba',
          ).length;
      }
      // A slim localStorage card can predate verification of its IndexedDB rows.
      for (const episode of merged.episodes) {
        const recipe = merged.recipes[episode.id];
        if (
          isBaRecipe(recipe) &&
          recipe.cachedSource &&
          (recipe.englishVerified !== undefined || recipe.chineseChecked)
        ) {
          episode.textLocales = recipe.englishVerified ? ['ja', 'en'] : ['ja'];
          if (recipe.cachedSource.chinese) episode.textLocales.push('zh-CN');
        }
      }
      preview = null;
      snapshot = merged;
      notifyListeners();
    }
    if (preview) {
      preview = null;
      notifyListeners();
    }
    hydrated = true;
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
  userEpisodes: readonly Episode[] = getUserCatalogSnapshot().episodes,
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

function isBaRecipe(
  recipe: DynamicRecipeRecord | undefined,
): recipe is BaLiveRecipe {
  return recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local';
}

function applyUpsert(
  current: UserCatalogSnapshot,
  input: UpsertUserCatalogInput,
) {
  const byId = new Map(current.episodes.map((ep) => [ep.id, ep]));
  let added = 0;
  let updated = 0;
  for (const raw of input.episodes ?? []) {
    if (input.builtInIds?.has(raw.id)) continue;
    const ep: Episode = { ...raw, userDiscovered: true };
    if (byId.has(ep.id)) updated++;
    else added++;
    byId.set(ep.id, ep);
  }
  const nextRecipes = { ...current.recipes };
  let baSourcesChanged = false;
  for (const [id, recipe] of Object.entries(input.recipes ?? {})) {
    if (input.builtInIds?.has(id)) continue;
    if (isBaRecipe(recipe) || isBaRecipe(current.recipes[id]))
      baSourcesChanged = true;
    nextRecipes[id] = recipe;
  }
  const next: UserCatalogSnapshot = {
    version: 1,
    episodes: [...byId.values()],
    covers: { ...current.covers, ...(input.covers ?? {}) },
    recipes: nextRecipes,
    syncState: { ...current.syncState, ...(input.syncState ?? {}) },
  };
  return { added, updated, next, baSourcesChanged };
}

export async function upsertUserCatalog(
  input: UpsertUserCatalogInput,
): Promise<{ added: number; updated: number; snapshot: UserCatalogSnapshot }> {
  if (preview || previewPromise) await hydrateUserCatalog();
  const { added, updated, next, baSourcesChanged } = applyUpsert(
    snapshot,
    input,
  );
  await persistSnapshot(
    next,
    baSourcesChanged ? undefined : (stored) => applyUpsert(stored, input).next,
  );
  return { added, updated, snapshot: next };
}

export async function setGameSyncState(
  game: GameId,
  state: GameSyncState,
): Promise<UserCatalogSnapshot> {
  if (preview || previewPromise) await hydrateUserCatalog();
  const edit: MetadataEdit = (current) => ({
    ...current,
    syncState: { ...current.syncState, [game]: state },
  });
  const next = edit(snapshot);
  await persistSnapshot(next, edit);
  return next;
}

export async function updateEpisodeDiagnostics(
  episodeId: string,
  diagnostics: CompilerDiagnostic[],
): Promise<void> {
  if (preview || previewPromise) await hydrateUserCatalog();
  const current = snapshot.episodes.find((ep) => ep.id === episodeId);
  if (!current) return;
  const source = current.dynamicSource;
  const previous = source?.diagnostics ?? [];
  // Skip both storage writes and listener notifications for unchanged warnings.
  if (
    source?.kind &&
    source.discoveredAt &&
    previous.length === diagnostics.length &&
    diagnostics.every(({ code, row, detail }, i) => {
      const prior = previous[i];
      return (
        prior?.code === code && prior.row === row && prior.detail === detail
      );
    })
  )
    return;

  const discoveredAt = source?.discoveredAt ?? new Date().toISOString();
  const edit: MetadataEdit = (stored) => {
    const index = stored.episodes.findIndex((ep) => ep.id === episodeId);
    if (index < 0) return stored;
    const episodes = [...stored.episodes];
    const episode = episodes[index];
    const prior = episode.dynamicSource;
    episodes[index] = {
      ...episode,
      dynamicSource: {
        ...prior,
        kind: prior?.kind ?? (episode.game === 'ba' ? 'ba-live' : 'pjsk-live'),
        discoveredAt: prior?.discoveredAt ?? discoveredAt,
        diagnostics: diagnostics.length ? diagnostics : undefined,
      },
    };
    return { ...stored, episodes };
  };
  await persistSnapshot(edit(snapshot), edit);
}

export function getDynamicRecipe(
  episodeId: string,
): DynamicRecipeRecord | undefined {
  return getUserCatalogSnapshot().recipes[episodeId];
}

export function getUserCover(
  game: string,
  collectionId: string,
): CoverArt | undefined {
  return getUserCatalogSnapshot().covers[`${game}:${collectionId}`];
}

// Cache matching ignores fragments but preserves the origin and query.
function cacheKey(request: Request) {
  return request.url.split('#', 1)[0];
}

async function skipUncachedUrls(media: Cache, urls: Set<string>) {
  // A full cache scan isn't worth it for a few individual deletions.
  if (urls.size < 256) return;
  try {
    const keys = await media.keys();
    if (!keys.length) {
      urls.clear();
      return;
    }
    // keys() already materializes every Request. Index only the candidates
    // and release the snapshot before awaiting any deletes.
    const candidates = new Map<string, string>();
    for (const url of urls) candidates.set(url, cacheKey(new Request(url)));
    const missing = new Set(candidates.values());
    for (const key of keys) missing.delete(cacheKey(key));
    for (const [url, key] of candidates) {
      if (missing.has(key)) urls.delete(url);
    }
  } catch {
    // Enumeration or Request construction failed. Try the original deletes.
  }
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
    const media = await openMediaCache();
    for (const url of urls) {
      if (keepUrls.has(url)) urls.delete(url);
    }
    await skipUncachedUrls(media, urls);
    for (const url of urls) {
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

function applyRemoval(
  current: UserCatalogSnapshot,
  removeSet: ReadonlySet<string>,
) {
  const remainingEpisodes = current.episodes.filter(
    (ep) => !removeSet.has(ep.id),
  );
  const removedRecipes: DynamicRecipeRecord[] = [];
  const nextRecipes = { ...current.recipes };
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
  for (const [key, cover] of Object.entries(current.covers)) {
    if (activeCollections.has(key)) nextCovers[key] = cover;
  }

  const next = {
    ...current,
    episodes: remainingEpisodes,
    covers: nextCovers,
    recipes: nextRecipes,
  };
  return { next, removedRecipes };
}

export async function removeUserEpisodes(
  episodeIds: readonly string[],
  options: RemoveUserEpisodesOptions = {},
): Promise<{ removedIds: string[]; deletedCacheEntries: number }> {
  if (preview || previewPromise) await hydrateUserCatalog();
  const removeSet = new Set(episodeIds);
  const removedEpisodes = snapshot.episodes.filter((ep) =>
    removeSet.has(ep.id),
  );
  if (!removedEpisodes.length)
    return { removedIds: [], deletedCacheEntries: 0 };

  const { next, removedRecipes } = applyRemoval(snapshot, removeSet);
  // Build keep set including remaining dynamic episodes' assets
  const keepUrls = new Set(options.keepUrls ?? []);
  for (const ep of next.episodes) {
    for (const asset of ep.assets) keepUrls.add(asset);
    if (ep.content?.url) keepUrls.add(ep.content.url);
    if (ep.content?.sceneUrl) keepUrls.add(ep.content.sceneUrl);
  }

  await persistSnapshot(
    next,
    removedRecipes.some(isBaRecipe)
      ? undefined
      : (stored) => applyRemoval(stored, removeSet).next,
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
  if (preview || previewPromise) await hydrateUserCatalog();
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
  if (preview || previewPromise) await hydrateUserCatalog();
  const ids = snapshot.episodes.map((ep) => ep.id);
  const result = await removeUserEpisodes(ids, options);
  await persistSnapshot(emptySnapshot());
  return result;
}

export async function resetUserCatalogForTests(): Promise<void> {
  snapshot = emptySnapshot();
  preview = null;
  previewPromise = null;
  startupHydration = null;
  hydrated = false;
  pendingEdits = [];
  pendingLocal = [];
  hydratingPromise = null;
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
