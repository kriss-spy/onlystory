import { fetchPjsk } from '../android';
import type { CompilerDiagnostic, Episode, Locale } from '../model';
import type { CoverArt } from '../covers';
import type { Program } from '../playback/pjsk/types';
import {
  assetBase,
  catalogEntries,
  decodeScenario,
  masterUrl,
  safeAssetPath,
} from '../../scripts/pjsk-scenario-core.mjs';
import {
  collectPjskCostumes,
  compilePjskDownloadText,
  compilePjskEpisode,
} from '../../scripts/pjsk-program.mjs';
import { builtInEpisodeIds } from '../content';
import {
  getDynamicRecipe,
  getUserCatalogSnapshot,
  updateEpisodeDiagnostics,
  upsertUserCatalog,
  type PjskLiveRecipe,
} from './user-catalog';
import { sharePendingPjskRequest } from './pjsk-pending';
import { PjskNetworkError, pjskNetworkFailure } from './pjsk-recipe';
import { PJSK_MAX_CONCURRENT_FILES, type DownloadProgress } from './pjsk';

export type PjskLiveRegion = 'cn' | 'jp' | 'en' | 'tc' | 'kr';

export const PJSK_LIVE2D_BASE =
  'https://storage.sekai.best/sekai-live2d-assets/';

export function pjskMasterBase(region: PjskLiveRegion = 'cn'): string {
  const repository =
    region === 'jp' ? 'sekai-master-db-diff' : `sekai-master-db-${region}-diff`;
  return `https://raw.githubusercontent.com/Sekai-World/${repository}/main/`;
}

const MAIN_GROUPS: Record<string, string> = {
  idol: 'MORE MORE JUMP!',
  light_sound: 'Leo/need',
  piapro: 'VIRTUAL SINGER',
  school_refusal: '25点，Nightcord见。',
  street: 'Vivid BAD SQUAD',
  theme_park: 'Wonderlands×Showtime',
};

const REGION_TEXT_LOCALE: Record<PjskLiveRegion, Locale> = {
  cn: 'zh-CN',
  tc: 'zh-CN',
  jp: 'ja',
  en: 'en',
  kr: 'ja',
};

interface RawPjskEvent {
  id: number;
  name: string;
  assetbundleName: string;
  startAt: number;
  unit?: string;
}

interface RawEventStoryUnit {
  eventStoryId: number | string;
  unit: string;
  eventStoryUnitRelation?: string;
  seq?: number;
}

interface RawCharacter2d {
  id: number;
  assetName?: string;
  unit?: string;
}

interface RawLive2dModelEntry {
  modelBase: string;
  modelPath: string;
  modelFile: string;
}

export interface PjskLiveDiffInput {
  region: PjskLiveRegion;
  mediaRegion?: PjskLiveRegion;
  eventsRows: RawPjskEvent[];
  eventStoriesRows: Record<string, unknown>[];
  unitStoriesRows?: Record<string, unknown>[];
  eventStoryUnitsRows?: RawEventStoryUnit[];
  existingIds: ReadonlySet<string>;
  discoveredAt?: string;
}

export interface PjskLiveDiffResult {
  episodes: Episode[];
  covers: Record<string, CoverArt>;
  recipes: Record<string, PjskLiveRecipe>;
  version: string;
  newEventCount: number;
}

function formatReleaseDate(
  timestampMs: number,
  region: PjskLiveRegion,
): string {
  if (!Number.isFinite(timestampMs)) return '';
  const offsetHours = region === 'jp' ? 9 : 8;
  return new Date(timestampMs + offsetHours * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function indexStoryUnits(rows: RawEventStoryUnit[]) {
  const byId = new Map<string, RawEventStoryUnit[]>();
  for (const row of rows) {
    const id = String(row.eventStoryId);
    const units = byId.get(id) ?? [];
    units.push(row);
    byId.set(id, units);
  }
  return byId;
}

function resolveEventGroup(
  event: RawPjskEvent,
  unitsById: ReadonlyMap<string, RawEventStoryUnit[]>,
  storyId: string,
): string | undefined {
  const eventId = String(event.id);
  const eventUnits = unitsById.get(eventId) ?? [];
  const relations =
    storyId === eventId
      ? eventUnits
      : eventUnits.concat(unitsById.get(storyId) ?? []);
  const main = [
    ...new Set(
      relations
        .filter((row) => row.eventStoryUnitRelation === 'main')
        .map((row) => row.unit),
    ),
  ];
  const all = [...new Set(relations.map((row) => row.unit))];
  if (main.length === 1) return main[0];
  if (all.length > 1) return 'mixed';
  if (all[0]) return all[0];
  if (event.unit && event.unit !== 'none') return event.unit;
  return undefined;
}

/**
 * Pure diff against existing built-in + user-discovered catalog IDs.
 * Constructs Episode records, cover art metadata, and dynamic acquisition recipes.
 */
export function diffPjskCatalog(input: PjskLiveDiffInput): PjskLiveDiffResult {
  return diffPjskEntries(
    input,
    catalogEntries(input.eventStoriesRows, input.region, 'event'),
    catalogEntries(input.unitStoriesRows ?? [], input.region, 'unit'),
  );
}

function diffPjskEntries(
  input: Omit<PjskLiveDiffInput, 'eventStoriesRows' | 'unitStoriesRows'>,
  eventEntries: ReturnType<typeof catalogEntries>,
  unitEntries: ReturnType<typeof catalogEntries>,
): PjskLiveDiffResult {
  const region = input.region;
  const mediaRegion = input.mediaRegion ?? 'jp';
  const discoveredAt = input.discoveredAt ?? new Date().toISOString();
  const textLocale = REGION_TEXT_LOCALE[region];
  const eventById = new Map(
    input.eventsRows.map((event) => [String(event.id), event]),
  );
  let unitsById: Map<string, RawEventStoryUnit[]> | undefined;

  const maxEventId = input.eventsRows.reduce(
    (max, event) => (event.id > max ? event.id : max),
    0,
  );
  const version = `${region}-events-${maxEventId}-${eventEntries.length + unitEntries.length}`;

  const episodes: Episode[] = [];
  const covers: Record<string, CoverArt> = {};
  const recipes: Record<string, PjskLiveRecipe> = {};
  const newCollections = new Set<string>();

  const buildEpisode = (entry: (typeof eventEntries)[number]) => {
    if (input.existingIds.has(entry.id)) return;
    let storyTitle: string;
    let category: Episode['category'];
    let collectionId: string;
    let group: string | undefined;
    let date = '';
    const bundle = String(entry.metadata.chapter.assetbundleName ?? '');

    if (entry.kind === 'unit') {
      if (!Object.hasOwn(MAIN_GROUPS, entry.collection)) return;
      storyTitle = `${MAIN_GROUPS[entry.collection]} · 主线故事`;
      category = 'Main story';
      collectionId = `pjsk-${region}-${entry.collection}-main`;
      group = entry.collection;
      date = '2020-09-30';
    } else {
      const event = eventById.get(entry.collection);
      if (!event) return;
      storyTitle = event.name;
      category = 'Event';
      collectionId = `pjsk-${region}-event-${event.id}`;
      unitsById ??= indexStoryUnits(input.eventStoryUnitsRows ?? []);
      group = resolveEventGroup(
        event,
        unitsById,
        String(entry.metadata.chapter.id ?? event.id),
      );
      date = formatReleaseDate(event.startAt, region);
      const coverKey = `pjsk:${collectionId}`;
      if (!covers[coverKey] && bundle) {
        covers[coverKey] = {
          url: `${assetBase(region)}event_story/${safeAssetPath(bundle)}/screen_image/banner_event_story.png`,
          position: 'center',
          width: 560,
          height: 234,
          kind: 'official-game-art',
        };
      }
    }

    const programUrl = `/private/pjsk/live/${entry.id}/program.json`;
    const textUrl = `/private/pjsk/live/${entry.id}/text.json`;
    const scenarioUrl = `${assetBase(region)}${entry.path}`;

    const episode: Episode = {
      id: entry.id,
      game: 'pjsk',
      story: storyTitle,
      title: entry.title,
      description:
        region === 'jp'
          ? `ライブ取得 · 第${entry.episodeNo}話`
          : `在线同步 · 第 ${entry.episodeNo} 话`,
      category,
      order: entry.episodeNo,
      date,
      minutes: 5,
      availability: 'remote',
      capabilities: [
        'Live2D characters',
        'Original backgrounds',
        'BGM & sound effects',
      ],
      origin: 'game',
      acquisition: 'pjsk-live-v1',
      userDiscovered: true,
      dynamicSource: {
        kind: 'pjsk-live',
        discoveredAt,
        version,
        coverUrl: covers[`pjsk:${collectionId}`]?.url,
      },
      textLocales: [textLocale],
      collectionId,
      ...(group ? { group } : {}),
      entryNodeId: `${entry.scenarioId}:0`,
      content: {
        url: textUrl,
        count: 0,
        format: 'pjsk-text-v1',
      },
      renderer: {
        id: 'pjsk',
        payload: { url: programUrl },
      },
      assets: [textUrl, programUrl],
      nodes: [],
    };

    episodes.push(episode);
    newCollections.add(collectionId);
    recipes[entry.id] = {
      kind: 'pjsk-live',
      episodeId: entry.id,
      region,
      mediaRegion,
      storyKind: entry.kind,
      collection: entry.collection,
      bundle,
      scenarioId: entry.scenarioId,
      scenarioUrl,
      title: entry.title,
      episodeNo: entry.episodeNo,
      chapterNo: entry.chapterNo,
      programUrl,
      textUrl,
    };
  };

  for (const entry of [...unitEntries, ...eventEntries]) {
    buildEpisode(entry);
  }

  return {
    episodes,
    covers,
    recipes,
    version,
    newEventCount: newCollections.size,
  };
}

export interface PjskLiveSyncOptions {
  region?: PjskLiveRegion;
  mediaRegion?: PjskLiveRegion;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

export interface PjskLiveSyncResult {
  discoveredEpisodes: number;
  discoveredEvents: number;
  totalUserEpisodes: number;
  version: string;
  syncedAt: string;
}

async function fetchJson<Row, T>(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
  read: (rows: Row[]) => T,
): Promise<T> {
  // Validate each Android candidate before accepting it. A 200 response can
  // still be an error page, the wrong table, or an older branch snapshot.
  let parsed: T | undefined;
  const parse = (bytes: Uint8Array<ArrayBuffer>) => {
    const rows = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    if (!Array.isArray(rows) || !rows.length)
      throw Error(`Invalid or empty Project SEKAI table: ${url}`);
    return read(rows);
  };
  const validate = (bytes: Uint8Array<ArrayBuffer>) => {
    parsed = parse(bytes);
  };
  const init = { credentials: 'omit', signal } as const;
  const response =
    fetchImpl === fetchPjsk
      ? await fetchPjsk(url, init, undefined, validate)
      : await fetchImpl(url, init);
  if (response.status !== 200)
    throw new Error(`PJSK master request failed (${response.status}): ${url}`);
  return parsed ?? parse(new Uint8Array(await response.arrayBuffer()));
}

/**
 * Headless PJSK live metadata sync. Fetches Sekai-World master JSONs,
 * diffs against built-in + user catalog, and persists newly discovered stories.
 */
export async function syncPjskLiveCatalog(
  options: PjskLiveSyncOptions = {},
): Promise<PjskLiveSyncResult> {
  const region = options.region ?? 'cn';
  const mediaRegion = options.mediaRegion ?? 'jp';
  const fetchImpl = options.fetchImpl ?? fetchPjsk;
  const signal = options.signal;
  const base = pjskMasterBase(region);
  const snapshot = getUserCatalogSnapshot();
  const previous = /^(\w+)-events-(\d+)-(\d+)$/.exec(
    snapshot.syncState.pjsk?.version ?? '',
  );
  const sameRegion = previous?.[1] === region;
  const known = Object.values(snapshot.recipes).filter(
    (recipe): recipe is PjskLiveRecipe =>
      recipe.kind === 'pjsk-live' && recipe.region === region,
  );
  const readStories =
    (kind: 'event' | 'unit') => (rows: Record<string, unknown>[]) => {
      const entries = catalogEntries(rows, region, kind);
      const ids = new Set(entries.map((entry) => entry.id));
      if (
        !entries.length ||
        known.some(
          (recipe) => recipe.storyKind === kind && !ids.has(recipe.episodeId),
        )
      )
        throw Error(`Incomplete Project SEKAI ${kind} stories.`);
      if (
        kind === 'event' &&
        rows.some(
          (row) =>
            !Number.isSafeInteger(row.eventId) ||
            !Array.isArray(row.eventStoryEpisodes) ||
            !row.eventStoryEpisodes.length,
        )
      )
        throw Error('Invalid Project SEKAI event story.');
      if (kind === 'unit' && rows.some((row) => typeof row.unit !== 'string'))
        throw Error('Invalid Project SEKAI unit story.');
      return entries;
    };

  options.onProgress?.('Fetching Project SEKAI catalog metadata…');
  const [eventsRows, eventEntries, unitEntries, eventStoryUnitsRows] =
    await Promise.all([
      fetchJson(
        `${base}events.json`,
        fetchImpl,
        signal,
        (rows: RawPjskEvent[]) => {
          const ids = new Set(rows.map((row) => row.id));
          if (
            ids.size !== rows.length ||
            rows.some(
              (row) =>
                !Number.isSafeInteger(row.id) ||
                typeof row.name !== 'string' ||
                !row.name.trim() ||
                !Number.isSafeInteger(row.startAt),
            )
          )
            throw Error('Invalid Project SEKAI event metadata.');
          if (sameRegion && !ids.has(Number(previous[2])))
            throw Error('Stale Project SEKAI event metadata.');
          return rows;
        },
      ),
      fetchJson(
        masterUrl(region, 'event'),
        fetchImpl,
        signal,
        readStories('event'),
      ),
      fetchJson(
        masterUrl(region, 'unit'),
        fetchImpl,
        signal,
        readStories('unit'),
      ).catch((error) => {
        if (known.some((recipe) => recipe.storyKind === 'unit')) throw error;
        return [];
      }),
      fetchJson(
        `${base}eventStoryUnits.json`,
        fetchImpl,
        signal,
        (rows: RawEventStoryUnit[]) => {
          if (
            rows.some(
              (row) =>
                !Number.isSafeInteger(row.eventStoryId) ||
                typeof row.unit !== 'string',
            )
          )
            throw Error('Invalid Project SEKAI event units.');
          return rows;
        },
      ).catch(() => []),
    ]);

  signal?.throwIfAborted();
  const eventIds = new Set(eventsRows.map((event) => String(event.id)));
  if (eventEntries.some((entry) => !eventIds.has(entry.collection)))
    throw Error('Project SEKAI event tables do not match.');
  if (
    sameRegion &&
    eventEntries.length + unitEntries.length < Number(previous[3])
  )
    throw Error('Incomplete Project SEKAI catalog.');
  const currentSnapshot = getUserCatalogSnapshot();
  const existingIds = new Set<string>([
    ...builtInEpisodeIds,
    ...currentSnapshot.episodes.map((ep) => ep.id),
  ]);

  const syncedAt = new Date().toISOString();
  const diff = diffPjskEntries(
    {
      region,
      mediaRegion,
      eventsRows,
      eventStoryUnitsRows,
      existingIds,
      discoveredAt: syncedAt,
    },
    eventEntries,
    unitEntries,
  );

  const pjskCount =
    currentSnapshot.episodes.filter((ep) => ep.game === 'pjsk').length +
    diff.episodes.length;
  await upsertUserCatalog({
    episodes: diff.episodes,
    covers: diff.covers,
    recipes: diff.recipes,
    builtInIds: builtInEpisodeIds,
    syncState: {
      pjsk: {
        lastSyncedAt: syncedAt,
        version: diff.version,
        catalogUrl: `${base}events.json`,
        discoveredCount: pjskCount,
      },
    },
  });

  return {
    discoveredEpisodes: diff.episodes.length,
    discoveredEvents: diff.newEventCount,
    totalUserEpisodes: pjskCount,
    version: diff.version,
    syncedAt,
  };
}

// --- Dynamic PJSK Chapter Importer ---

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
}

function extensionOf(url: string): string {
  const pathname = new URL(url).pathname;
  const match = /(\.[a-zA-Z0-9]+)$/.exec(pathname);
  return match ? match[1].toLowerCase() : '.bin';
}

function contentTypeFor(ext: string): string {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.json' || ext === '.asset') return 'application/json';
  return 'application/octet-stream';
}

async function mapBounded<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(Math.max(1, limit), items.length) },
      async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          results[idx] = await fn(items[idx], idx);
        }
      },
    ),
  );
  return results;
}

async function fetchAsset(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
) {
  const networkFailure = pjskNetworkFailure(url, signal);
  const response = await fetchImpl(url, { credentials: 'omit', signal }).catch(
    networkFailure,
  );
  if (response.status !== 200)
    throw new PjskNetworkError(url, `HTTP ${response.status}`);
  const bytes = new Uint8Array(
    await response.arrayBuffer().catch(networkFailure),
  );
  if (!bytes.length) throw new PjskNetworkError(url, 'Empty response.');
  signal.throwIfAborted();
  return { bytes, sha256: await sha256Hex(bytes) };
}

const fetchCharacters = sharePendingPjskRequest((url, fetchImpl, signal) =>
  fetchJson(url, fetchImpl, signal, (rows: RawCharacter2d[]) => {
    if (
      !rows.some((row) => row.assetName) ||
      rows.some(
        (row) =>
          !Number.isSafeInteger(row.id) ||
          (row.assetName !== undefined && typeof row.assetName !== 'string') ||
          (row.unit !== undefined && typeof row.unit !== 'string'),
      )
    )
      throw Error('Invalid Project SEKAI character metadata.');
    return rows;
  }),
);
const fetchModelList = sharePendingPjskRequest((url, fetchImpl, signal) =>
  fetchJson(url, fetchImpl, signal, (rows: RawLive2dModelEntry[]) => rows),
);
const fetchModelAsset = sharePendingPjskRequest(fetchAsset);

export interface DynamicPjskDownloadOptions {
  fetchImpl?: typeof fetch;
  maxConcurrentFiles?: number;
}

/**
 * Dynamically fetch, resolve media + Live2D models, compile in tolerant mode,
 * and store a user-discovered PJSK chapter into `onlystory.media.v1`.
 */
export async function downloadDynamicPjskChapter(
  episode: Episode,
  cache: Cache,
  signal: AbortSignal,
  progress: (value: DownloadProgress) => void,
  options: DynamicPjskDownloadOptions = {},
): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetchPjsk;
  const concurrency = Math.max(
    1,
    options.maxConcurrentFiles ?? PJSK_MAX_CONCURRENT_FILES,
  );
  const recipe = getDynamicRecipe(episode.id);
  if (!recipe || recipe.kind !== 'pjsk-live') {
    throw new Error('Missing dynamic download recipe for this PJSK chapter.');
  }

  const diagnostics: CompilerDiagnostic[] = [];
  const state: DownloadProgress = {
    bytes: 0,
    total: 0,
    filesDone: 0,
    filesTotal: 1,
    message: 'Fetching live scenario script',
  };
  progress({ ...state });

  const storedFiles = new Map<
    string,
    { url: string; sourceUrl?: string; sha256: string; bytes: number }
  >();
  // Keep deduplication for the full chapter without pinning completed downloads.
  const urlCache = new Map<
    string,
    Promise<{
      url: string;
      sourceUrl: string;
      sha256: string;
      bytes: number;
    }>
  >();

  const storeBytes = async (
    url: string,
    bytes: Uint8Array<ArrayBuffer>,
    contentType: string,
    sourceUrl?: string,
  ) => {
    const sha256 = await sha256Hex(bytes);
    signal.throwIfAborted();
    await cache.put(
      url,
      new Response(bytes, {
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(bytes.byteLength),
        },
      }),
    );
    storedFiles.set(url, { url, sourceUrl, sha256, bytes: bytes.byteLength });
  };

  const fetchAndStore = (sourceUrl: string) => {
    const existing = urlCache.get(sourceUrl);
    if (existing) return existing;
    const job = (async () => {
      signal.throwIfAborted();
      const { bytes, sha256 } = sourceUrl.startsWith(PJSK_LIVE2D_BASE)
        ? await fetchModelAsset(recipe, sourceUrl, fetchImpl, signal)
        : await fetchAsset(sourceUrl, fetchImpl, signal);
      signal.throwIfAborted();
      const ext = extensionOf(sourceUrl);
      const localUrl = `/private/pjsk/assets/${sha256}${ext}`;
      await cache.put(
        localUrl,
        new Response(bytes, {
          headers: {
            'Content-Type': contentTypeFor(ext),
            'Content-Length': String(bytes.byteLength),
          },
        }),
      );
      signal.throwIfAborted();
      state.bytes += bytes.byteLength;
      state.total += bytes.byteLength;
      state.filesDone++;
      progress({ ...state });
      const record = {
        url: localUrl,
        sourceUrl,
        sha256,
        bytes: bytes.byteLength,
      };
      storedFiles.set(localUrl, record);
      return record;
    })();
    urlCache.set(sourceUrl, job);
    void job.catch(() => urlCache.delete(sourceUrl));
    return job;
  };

  // Each model rewrite needs its own mutable copy, even for a shared URL.
  const readStoredJson = async (url: string) => {
    const response = await cache.match(url);
    if (!response) throw new Error(`Missing cached JSON: ${url}`);
    return response.json();
  };

  const fetchFirstAvailable = async (candidates: string[]) => {
    const unique = [...new Set(candidates)];
    let lastError: unknown;
    for (const url of unique) {
      try {
        return await fetchAndStore(url);
      } catch (error) {
        lastError = error;
        if (signal.aborted) throw error;
      }
    }
    throw lastError ?? new Error('No candidate URLs provided.');
  };

  // 1. Fetch scenario JSON
  const scenarioFile = await fetchAndStore(recipe.scenarioUrl);
  const source = (await readStoredJson(scenarioFile.url)) as Record<
    string,
    any
  >;
  const decoded = decodeScenario(source, recipe.scenarioId);

  // 2. Fetch character metadata and Live2D model index (best-effort)
  state.message = 'Resolving scene assets and models';
  progress({ ...state });
  const [characters, modelList] = await Promise.all([
    fetchCharacters(
      recipe,
      `${pjskMasterBase(recipe.region)}character2ds.json`,
      fetchImpl,
      signal,
    ).catch(() => [] as RawCharacter2d[]),
    fetchModelList(
      recipe,
      `${PJSK_LIVE2D_BASE}live2d/model_list.json`,
      fetchImpl,
      signal,
    ).catch(() => [] as RawLive2dModelEntry[]),
  ]);

  signal.throwIfAborted();
  const mediaBase = assetBase(recipe.mediaRegion);
  const media: Program['media'] = {
    region: recipe.mediaRegion,
    backgrounds: {},
    videoBackgrounds: {},
    music: {},
    sounds: {},
    voices: {},
    models: {},
    movies: {},
    performances: {},
    effects: {},
    effectAssets: {},
    files: [],
  };

  // 3. Resolve backgrounds, BGM, SE, voices
  const mediaDeps = decoded.dependencies.filter((dep) =>
    ['background', 'bgm', 'voice', 'sound-effect'].includes(dep.kind),
  );
  const costumes = [...collectPjskCostumes(source).entries()];
  const movies = ((source.SpecialEffectData as any[]) ?? []).filter(
    (rec) => rec.EffectType === 19 && rec.StringVal,
  );
  state.filesTotal = 1 + mediaDeps.length + movies.length + costumes.length * 4;
  progress({ ...state });

  await mapBounded(mediaDeps, concurrency, async (dep) => {
    const rawRef = dep.reference;
    const ref = dep.kind === 'voice' ? rawRef.trim() : rawRef;
    const candidates: string[] = [];
    if (dep.candidatePath) candidates.push(mediaBase + dep.candidatePath);
    if (dep.kind === 'sound-effect') {
      try {
        const safe = safeAssetPath(ref);
        const pack =
          /^se\d{5}$/.test(ref) && Number(ref.slice(2)) <= 528
            ? 'se_pack00001'
            : 'se_pack00001_b';
        if (recipe.storyKind === 'event' && recipe.bundle) {
          candidates.unshift(
            `${mediaBase}event_story/${safeAssetPath(recipe.bundle)}/scenario_se/${safe}.mp3`,
          );
        }
        candidates.push(`${mediaBase}sound/scenario/se/${pack}/${safe}.mp3`);
      } catch {
        // Invalid path handled below
      }
    }
    if (dep.kind === 'voice') {
      const talkVoice = ((source.TalkData as any[]) ?? [])
        .flatMap((t) => t.Voices ?? [])
        .find((v: any) => v.VoiceId === rawRef);
      const character = characters.find(
        (c) => c.id === talkVoice?.Character2dId,
      );
      const encoded = encodeURIComponent(rawRef);
      if (character?.assetName && character?.unit) {
        candidates.push(
          `${mediaBase}sound/scenario/part_voice/${character.assetName}_${character.unit}/${encoded}.mp3`,
          `${mediaBase}sound/scenario/voice/part_voice_${character.assetName}_${character.unit}/${encoded}.mp3`,
        );
      }
    }
    if (!candidates.length) {
      diagnostics.push({
        code: `missing-${dep.kind}`,
        detail: `No candidate URL for ${dep.kind}: ${rawRef}`,
      });
      return;
    }
    try {
      const file = await fetchFirstAvailable(candidates);
      if (dep.kind === 'background') media.backgrounds[rawRef] = file.url;
      else if (dep.kind === 'bgm') media.music[rawRef] = file.url;
      else if (dep.kind === 'sound-effect') media.sounds[rawRef] = file.url;
      else if (dep.kind === 'voice') media.voices[rawRef] = file.url;
    } catch (error) {
      diagnostics.push({
        code: `missing-${dep.kind}`,
        detail: `Failed to fetch ${dep.kind} ${rawRef}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  // 4. Resolve movies (best-effort)
  await mapBounded(movies, 2, async (rec) => {
    try {
      const name = safeAssetPath(rec.StringVal);
      const url = name.endsWith('_opening')
        ? `${mediaBase}movie/${name}/${name.slice(0, -'_opening'.length)}.mp4`
        : `${mediaBase}scenario/movie/${name}/${name}.mp4`;
      const file = await fetchAndStore(url);
      media.movies![name] = file.url;
    } catch (error) {
      diagnostics.push({
        code: 'missing-movie',
        detail: `Failed to fetch movie ${rec.StringVal}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  // 5. Resolve Live2D models, textures, physics, motions, expressions (best-effort)
  state.message = 'Downloading Live2D character models';
  progress({ ...state });
  await mapBounded(costumes, 3, async ([costume, required]) => {
    const modelEntry = modelList.find((m) => m.modelBase === costume);
    if (!modelEntry) {
      diagnostics.push({
        code: 'missing-model',
        detail: `Model not found in ${PJSK_LIVE2D_BASE}live2d/model_list.json: ${costume}`,
      });
      return;
    }
    try {
      const modelBase = `${PJSK_LIVE2D_BASE}live2d/model/${modelEntry.modelPath}/`;
      const modelFile = await fetchAndStore(modelBase + modelEntry.modelFile);
      const settings = (await readStoredJson(modelFile.url)) as {
        FileReferences: {
          Textures: string[];
          Motions?: Record<string, { File: string }[]>;
          Expressions?: unknown;
          [key: string]: unknown;
        };
      };
      const refs = settings.FileReferences;
      if (!refs) throw new Error('Missing FileReferences in model3.json');

      for (const key of ['Moc', 'Physics', 'Pose', 'DisplayInfo', 'UserData']) {
        if (typeof refs[key] === 'string' && refs[key]) {
          try {
            const fetched = await fetchFirstAvailable([
              modelBase + refs[key],
              (modelBase + refs[key]).toLowerCase(),
            ]);
            refs[key] = fetched.url;
          } catch (error) {
            if (key === 'Moc') throw error;
            delete refs[key];
          }
        }
      }

      refs.Textures = await mapBounded(
        refs.Textures ?? [],
        concurrency,
        async (tex) =>
          (
            await fetchFirstAvailable([
              modelBase + tex,
              (modelBase + tex).toLowerCase(),
            ])
          ).url,
      );

      // Find motion base directory
      const motionDir = modelEntry.modelPath.split('/').slice(0, -1).join('/');
      const motionBaseCandidates: string[] = [];
      for (
        let name = modelEntry.modelBase;
        name;
        name = name.includes('_') ? name.slice(0, name.lastIndexOf('_')) : ''
      ) {
        motionBaseCandidates.push(
          `${PJSK_LIVE2D_BASE}live2d/motion/${motionDir}/${name}_motion_base/BuildMotionData.json`,
        );
      }
      let motionBase = '';
      try {
        const motionIndex = await fetchFirstAvailable(motionBaseCandidates);
        motionBase = motionIndex.sourceUrl!.slice(
          0,
          -'BuildMotionData.json'.length,
        );
      } catch {
        // Models without a BuildMotionData.json can still render idle/static
      }

      const resolvedMotions: string[] = [];
      const resolvedExpressions: string[] = [];
      refs.Motions = { Motion: [], Facial: [] };

      const fetchTracks = async (
        names: string[],
        group: 'Motion' | 'Facial',
        folder: 'motion' | 'facial',
        targetList: string[],
      ) => {
        await mapBounded(names, concurrency, async (name) => {
          if (!motionBase) return;
          const encoded = encodeURIComponent(name);
          const normalized = name.replaceAll(' ', '');
          const candidates = [
            `${motionBase}${folder}/${encoded}.motion3.json`,
            `${motionBase}${folder}/${encoded}.motion3.json`.toLowerCase(),
            `${modelBase}motions/${encoded}.motion3.json`,
            ...(normalized !== name
              ? [
                  `${motionBase}${folder}/${encodeURIComponent(normalized)}.motion3.json`,
                ]
              : []),
          ];
          try {
            const track = await fetchFirstAvailable(candidates);
            refs.Motions![group].push({ File: track.url });
            targetList.push(name);
          } catch {
            diagnostics.push({
              code:
                group === 'Facial' ? 'missing-expression' : 'missing-motion',
              detail: `Missing ${group.toLowerCase()} ${name} for ${costume}`,
            });
          }
        });
      };

      await fetchTracks(
        [...required.motions].sort(),
        'Motion',
        'motion',
        resolvedMotions,
      );
      await fetchTracks(
        [...required.expressions].sort(),
        'Facial',
        'facial',
        resolvedExpressions,
      );
      delete refs.Expressions;

      const rewrittenBytes = new TextEncoder().encode(JSON.stringify(settings));
      const rewrittenSha = await sha256Hex(rewrittenBytes);
      const rewrittenUrl = `/private/pjsk/assets/${rewrittenSha}.model3.json`;
      await storeBytes(rewrittenUrl, rewrittenBytes, 'application/json');
      media.models[costume] = {
        id: [...required.characterIds][0] ?? 0,
        url: rewrittenUrl,
        motions: resolvedMotions,
        expressions: resolvedExpressions,
      };
    } catch (error) {
      diagnostics.push({
        code: 'missing-model',
        detail: `Failed to prepare Live2D model ${costume}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  // 6. Compile chapter on-client in tolerant mode and persist program + text
  signal.throwIfAborted();
  state.message = 'Compiling chapter';
  progress({ ...state });
  media.files = [...storedFiles.values()];

  const program = compilePjskEpisode(
    {
      entry: {
        id: recipe.episodeId,
        title: recipe.title,
        region: recipe.region,
        scenarioId: recipe.scenarioId,
      },
      scenario: decoded,
      report: { sourceIdentity: { sourceSha256: scenarioFile.sha256 } },
    },
    media,
    { tolerant: true },
  );

  const allDiagnostics = [...diagnostics, ...(program.diagnostics ?? [])];
  if (allDiagnostics.length) program.diagnostics = allDiagnostics;

  const text = compilePjskDownloadText(program, recipe.programUrl);
  const programBytes = new TextEncoder().encode(JSON.stringify(program));
  const textBytes = new TextEncoder().encode(JSON.stringify(text));
  await Promise.all([
    storeBytes(recipe.programUrl, programBytes, 'application/json'),
    storeBytes(recipe.textUrl, textBytes, 'application/json'),
  ]);

  signal.throwIfAborted();
  await updateEpisodeDiagnostics(episode.id, allDiagnostics);

  return [
    ...new Set([
      scenarioFile.url,
      ...storedFiles.keys(),
      recipe.programUrl,
      recipe.textUrl,
    ]),
  ];
}
