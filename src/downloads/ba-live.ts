import {
  needsChinese,
  readChineseDatabase,
  attachJapanChinese,
} from './ba/live-chinese';
import routes from '../ba-route-data.json';
import { captionTimeline, baTimeline } from '../playback/ba/cutscene';
import {
  addCutsceneRenders,
  captionKeys,
  timelineCaptions,
} from './ba/cutscenes';
import { sha256 } from './ba/output-cache.mjs';
import { planLiveVideos, videoSchema } from './ba/live-videos';
import { globalMediaSchema, globalTrack } from './ba/global-tables';
import {
  planSpineBackground,
  type LiveBackgroundModel,
} from './ba/live-backgrounds';
import { baSourceGaps, type BaSourceGap } from '../playback/ba/source-gaps';
import type { BaSpineBackgroundAsset } from '../playback/ba/types';
import {
  globalSnapshotRoot,
  globalManifestUrl,
  loadGlobalCatalog,
} from './ba/global-catalog';
import { planLiveEffects } from './ba/live-effects';
import { planLiveEmotions } from './ba/live-emotions';
import { fadeOne, restoreLiveFade } from '../playback/ba/live-transitions';
import { applyBaSourceCorrections } from '../playback/ba/source-corrections';
import { joinEventChapters, removeEmptyBaGroups } from './ba-event-chapters';
import {
  bundleMembers,
  planCharacters,
  type LiveCharacterModel,
} from './ba/live-characters';
import { liveEmotionSounds } from '../playback/ba/emotion-sounds';
import { canonicalBaScriptLine } from '../playback/ba/script';
import type { BaActorAsset, BaAssets } from '../playback/ba/types';
import type { CompilerDiagnostic, Episode } from '../model';
import { builtInEpisodeIds } from '../content';
import { scriptNameHash } from '../../scripts/ba-script-name.mjs';
import {
  canDecryptDatabase,
  decodeRow,
  decryptDatabase,
  loadSqlJs,
} from './ba/database.mjs';
import {
  baSqlCipherKeyUrl,
  isMissingBaMetadata,
  jpSnapshot,
  parseBaSqlCipherKey,
  pinnedDatabaseSha256,
  readBaMetadata,
} from './ba/catalog-metadata.mjs';
import {
  BUNDLED_BA_DATABASE_KEYS,
  DEFAULT_BA_ENDPOINTS,
  getActiveBaEndpoint,
  getActiveBaSchema,
  isAllowlistedBaUrl,
  type BaEndpointConfig,
  type BaRegion,
  type BaSchema,
} from './ba-config';
import {
  getDynamicRecipe,
  hydrateUserCatalog,
  getUserCatalogSnapshot,
  setGameSyncState,
  updateEpisodeDiagnostics,
  upsertUserCatalog,
  type BaLiveRecipe,
  type DynamicRecipeRecord,
} from './user-catalog';
import type {
  DesktopAllowlistedFetchResult,
  DesktopBaCatalogExtractionRequest,
  DesktopBaCatalogExtractionResult,
  DesktopCatalogAssetSpec,
  DesktopPreparedOriginal,
} from './providers';
import type { ImportProgress } from './ba';
import {
  catalogIndex,
  joinBaCatalogBatch,
  type BaCatalogBatch,
} from './ba/catalog-batch';
import { withBaPipelineSlot } from './ba/pipeline';

export interface BaCatalogVersionCheck {
  upToDate: boolean;
  currentVersion: string | null;
  latestVersion: string;
  resourceBaseUrl: string;
  tableCatalogUrl: string;
  mediaCatalogUrl: string;
  bundleCatalogUrl: string;
}

export interface BaCatalogEntry {
  path: string;
  name: string;
  url: string;
  bytes: number;
  crc: string;
  md5?: string;
  assetType: 'table' | 'media' | 'bundle';
  memberPaths?: string[];
  pinnedId?: number;
}

export interface BaAssetPlanInput {
  musicFallback?: BaSourceGap[];
  sha256?: string;
  pinnedId?: number;
  id: number;
  filename: string;
  path: string;
  url: string;
  bytes: number;
  crc: string;
  md5?: string;
  role:
    | 'video'
    | 'video-sound'
    | 'background'
    | 'bgm'
    | 'sound'
    | 'voice'
    | 'character-bundle'
    | 'emotion'
    | 'popup'
    | 'effect';
}

export interface BaAssetPlan {
  inputs: BaAssetPlanInput[];
  models: LiveCharacterModel[];
  outputs: {
    kind: 'video' | 'copy' | 'text' | 'texture' | 'vorbis';
    url: string;
    input: number;
    soundInput?: number;
    visualOnly?: boolean;
    member?: string;
    name?: string;
    mime?: string;
    sprite?: string;
    crop?: { x: number; y: number; width: number; height: number };
  }[];
  assets: {
    version: 1;
    region: 'JP' | 'GL';
    gameVersion: string;
    backgrounds: Record<
      string,
      | { renderer: 'image'; name: string; url: string }
      | (BaSpineBackgroundAsset & { url?: never })
    >;
    sourceGaps?: BaSourceGap[];
    blurBackgrounds?: number[];
    characters: Record<string, BaActorAsset>;
    music: Record<
      string,
      { url: string; gain: number; loopStart: number; loopEnd: number }
    >;
    sounds: Record<string, string>;
    voices: Record<string, string>;
    emotions: Record<string, string>;
    effects: Record<string, string>;
    videos: Record<string, string>;
    cutscenes?: BaAssets['cutscenes'];
    cutsceneCaptions?: BaAssets['cutsceneCaptions'];
    popups: Record<string, string>;
    transitions: Record<string, Record<string, unknown>>;
    files: { url: string; bytes: number; sha256: string }[];
  };
  missing: { kind: string; reference: string }[];
}

function joinCatalogUrl(base: string, relative: string): string {
  if (/^https:\/\//i.test(relative)) return relative;
  const normalizedBase = base.replace(/\/+$/, '');
  const normalizedRel = relative.replace(/^\/+/, '');
  return `${normalizedBase}/${normalizedRel}`;
}

export function extractBaServerInfo(
  serverInfo: unknown,
  endpoint: BaEndpointConfig,
): { resourceBaseUrl: string; version: string } {
  const obj = serverInfo as Record<string, any> | null;
  let resourceBaseUrl = '';
  let version = '';

  // Official Yostar JP ConnectionGroups layout
  const groups = obj?.ConnectionGroups;
  if (Array.isArray(groups) && groups.length) {
    const first = groups[0];
    const overrides = first?.OverrideConnectionGroups;
    if (Array.isArray(overrides) && overrides.length) {
      const latest = overrides[overrides.length - 1];
      if (typeof latest?.AddressablesCatalogUrlRoot === 'string') {
        resourceBaseUrl = latest.AddressablesCatalogUrlRoot;
      }
      if (typeof latest?.Name === 'string' && latest.Name) {
        version = latest.Name;
      }
    }
    if (
      !resourceBaseUrl &&
      typeof first?.AddressablesCatalogUrlRoot === 'string'
    ) {
      resourceBaseUrl = first.AddressablesCatalogUrlRoot;
    }
  }

  // Flat or GL server info formats
  if (!resourceBaseUrl && typeof obj?.AddressablesCatalogUrlRoot === 'string') {
    resourceBaseUrl = obj.AddressablesCatalogUrlRoot;
  }
  if (!resourceBaseUrl && typeof obj?.resourceBaseUrl === 'string') {
    resourceBaseUrl = obj.resourceBaseUrl;
  }
  if (!version) {
    const candidate =
      obj?.version ??
      obj?.resourceVersion ??
      obj?.gameVersion ??
      obj?.PatchVersion ??
      obj?.patchVersion;
    if (typeof candidate === 'string' && candidate.trim()) {
      version = candidate.trim();
    }
  }
  // The bundled resource root is a snapshot, never an implicit live response.
  if (endpoint !== DEFAULT_BA_ENDPOINTS.jp)
    resourceBaseUrl ||= endpoint.resourceBaseUrl ?? '';
  if (!resourceBaseUrl) {
    throw new Error(
      'Could not resolve Blue Archive resource base URL from server info.',
    );
  }
  if (!isAllowlistedBaUrl(resourceBaseUrl)) {
    throw new Error(
      `Resolved Blue Archive resource URL is not allowlisted: ${resourceBaseUrl}`,
    );
  }
  if (!version) {
    // Derive stable version tag from the resource root path segment (e.g. r96_...)
    const segments = new URL(resourceBaseUrl).pathname
      .split('/')
      .filter(Boolean);
    version = segments.at(-1) || resourceBaseUrl;
  }
  return { resourceBaseUrl: resourceBaseUrl.replace(/\/+$/, ''), version };
}

async function fetchAllowlistedJson(
  url: string,
  fetchImpl?: typeof fetch,
  desktopFetch?: (
    url: string,
    options?: { maxBytes?: number },
  ) => Promise<DesktopAllowlistedFetchResult>,
  signal?: AbortSignal,
  discoveryRegion?: BaRegion,
): Promise<unknown> {
  if (!isAllowlistedBaUrl(url)) {
    throw new Error(`Blue Archive URL is not allowlisted: ${url}`);
  }
  const desktop =
    desktopFetch ??
    (typeof window !== 'undefined'
      ? window.onlystoryDesktop?.fetchAllowlisted
      : undefined);
  if (!fetchImpl && desktop) {
    const read = async (target: string) => {
      signal?.throwIfAborted();
      const result = await desktop(target, { maxBytes: 32 * 1024 * 1024 });
      signal?.throwIfAborted();
      return result.bytes;
    };
    if (discoveryRegion)
      return readBaMetadata(
        url,
        read,
        getActiveBaEndpoint(discoveryRegion).source === 'bundled',
        signal,
      );
    return JSON.parse(new TextDecoder().decode(await read(url)));
  }
  if (!fetchImpl && typeof window !== 'undefined' && !window.onlystoryDesktop) {
    throw new Error(
      'Blue Archive sync needs the desktop app or an Onlystory library server. You can still import local files below.',
    );
  }
  const fn = fetchImpl ?? globalThis.fetch;
  const response = await fn(url, { credentials: 'omit', signal });
  if (!response.ok)
    throw new Error(`Blue Archive catalog request failed (${response.status})`);
  return response.json();
}

export interface BaVersionCheckOptions {
  region?: BaRegion;
  fetchImpl?: typeof fetch;
  desktopFetch?: (
    url: string,
    options?: { maxBytes?: number },
  ) => Promise<DesktopAllowlistedFetchResult>;
  signal?: AbortSignal;
}

/**
 * Fast version check against BA server info. Compares latest catalog version
 * against persisted syncState.ba.version so callers (including Issue #28 startup
 * sync) can skip re-downloading ExcelDB.db when unchanged.
 */
export async function checkBaCatalogVersion(
  options: BaVersionCheckOptions = {},
): Promise<BaCatalogVersionCheck> {
  const region = options.region ?? 'jp';
  const { config: endpoint } = getActiveBaEndpoint(region);
  const serverInfo = await fetchAllowlistedJson(
    endpoint.serverInfoUrl,
    options.fetchImpl,
    options.desktopFetch,
    options.signal,
    region,
  );
  return catalogVersion(endpoint, extractBaServerInfo(serverInfo, endpoint));
}

// Refresh older recipes once, including installations synced before
// timeline caption localization was retained. Never mix release roots.
function staleBaRecipes(region: BaRegion, root: string) {
  if (getActiveBaSchema(region).source !== 'bundled') return [];
  return Object.values(getUserCatalogSnapshot().recipes).filter(
    (r): r is BaLiveRecipe =>
      r.kind === 'ba-live' &&
      r.region === region &&
      r.resourceBaseUrl === root &&
      ((region === 'gl' &&
        root === globalSnapshotRoot &&
        !r.cachedTables?.backgrounds?.length) ||
        (r.cachedTables?.cutsceneCaptions === undefined &&
          (r.group === 52270 || r.group === 61) &&
          !!r.cachedSource?.content.some(
            (row) => baTimeline(String(row.ScriptKr ?? '')) === captionTimeline,
          ))),
  );
}

function catalogVersion(
  endpoint: BaEndpointConfig,
  {
    resourceBaseUrl,
    version: latestVersion,
  }: { resourceBaseUrl: string; version: string },
): BaCatalogVersionCheck {
  const { region } = endpoint;
  const previous = getUserCatalogSnapshot().syncState.ba;
  const currentVersion = previous?.version ?? null;
  return {
    upToDate:
      currentVersion === latestVersion &&
      !staleBaRecipes(region, resourceBaseUrl).length &&
      (!previous?.region || previous.region === region) &&
      (!previous?.resourceBaseUrl ||
        previous.resourceBaseUrl === resourceBaseUrl),
    currentVersion,
    latestVersion,
    resourceBaseUrl,
    tableCatalogUrl: joinCatalogUrl(resourceBaseUrl, endpoint.tableCatalogPath),
    mediaCatalogUrl: joinCatalogUrl(resourceBaseUrl, endpoint.mediaCatalogPath),
    bundleCatalogUrl: joinCatalogUrl(
      resourceBaseUrl,
      endpoint.bundleCatalogPath,
    ),
  };
}

export function parseBaTableCatalog(
  input: unknown,
  resourceBaseUrl: string,
): BaCatalogEntry[] {
  const obj = input as Record<string, any> | null;
  const entries: BaCatalogEntry[] = [];
  if (obj?.Table && typeof obj.Table === 'object') {
    for (const [key, value] of Object.entries(
      obj.Table as Record<string, any>,
    )) {
      const name = String(value?.Name ?? key);
      const bytes = Number(value?.Size ?? value?.size ?? 0);
      const crc = String(value?.Crc ?? value?.crc ?? '');
      if (!name || !bytes || !crc) continue;
      const relPath = name.startsWith('TableBundles/')
        ? name
        : `TableBundles/${name}`;
      entries.push({
        path: `Table/${name}`,
        name,
        url: joinCatalogUrl(resourceBaseUrl, relPath),
        bytes,
        crc,
        assetType: 'table',
      });
    }
  } else if (Array.isArray(obj?.assets)) {
    for (const item of obj.assets) {
      if (
        item.asset_type !== 'table' &&
        !String(item.path ?? '').startsWith('Table/')
      )
        continue;
      entries.push({
        path: String(item.path),
        name: String(item.path).split('/').at(-1) || '',
        url: String(item.url),
        bytes: Number(item.size ?? item.bytes ?? 0),
        crc: String(item.checksum?.value ?? item.crc ?? ''),
        assetType: 'table',
      });
    }
  }
  return entries;
}

export function parseBaMediaCatalog(
  input: unknown,
  resourceBaseUrl: string,
): BaCatalogEntry[] {
  const obj = input as Record<string, any> | null;
  const entries: BaCatalogEntry[] = [];
  if (obj?.Table && typeof obj.Table === 'object') {
    for (const [key, value] of Object.entries(
      obj.Table as Record<string, any>,
    )) {
      // JP uses lowercase "path". The table key is an extensionless lookup
      // name and cannot be used as the download URL.
      const rawPath = String(value?.path ?? value?.Path ?? key).replace(
        /\\/g,
        '/',
      );
      const fileName = String(
        value?.FileName ?? rawPath.split('/').at(-1) ?? key,
      );
      const bytes = Number(value?.Bytes ?? value?.Size ?? value?.bytes ?? 0);
      const crc = String(value?.Crc ?? value?.crc ?? '');
      if (!rawPath || !bytes || !crc) continue;
      const urlPath = rawPath.startsWith('MediaResources/')
        ? rawPath
        : `MediaResources/${rawPath.replace(/^Media\//, '')}`;
      entries.push({
        path: rawPath.startsWith('Media/') ? rawPath : `Media/${rawPath}`,
        name: fileName,
        url: joinCatalogUrl(resourceBaseUrl, urlPath),
        bytes,
        crc,
        assetType: 'media',
      });
    }
  } else if (Array.isArray(obj?.assets)) {
    for (const item of obj.assets) {
      if (
        item.asset_type !== 'media' &&
        !String(item.path ?? '').startsWith('Media/')
      )
        continue;
      entries.push({
        path: String(item.path),
        name: String(item.path).split('/').at(-1) || '',
        url: String(item.url),
        bytes: Number(item.size ?? item.bytes ?? 0),
        crc: String(item.checksum?.value ?? item.crc ?? ''),
        assetType: 'media',
      });
    }
  }
  return entries;
}

export function parseBaBundleCatalog(
  input: unknown,
  resourceBaseUrl: string,
  catalogUrl?: string,
): BaCatalogEntry[] {
  const obj = input as Record<string, any> | null;
  const entries: BaCatalogEntry[] = [];
  const packRoot = catalogUrl?.endsWith('/BundlePackingInfo.json')
    ? new URL('.', catalogUrl).href
    : joinCatalogUrl(resourceBaseUrl, 'Android_PatchPack');
  // The downloadable files are ZIP packs. Nested BundleFiles carry Unity
  // checksums, so only use the outer size and CRC to verify the transfer.
  for (const packs of [obj?.FullPatchPacks, obj?.UpdatePacks]) {
    if (!Array.isArray(packs)) continue;
    for (const pack of packs) {
      const name = pack?.PackName;
      const bytes = Number(pack?.PackSize);
      const crc = String(pack?.Crc ?? '');
      if (
        typeof name !== 'string' ||
        !/^[a-z0-9_.-]+\.zip$/i.test(name) ||
        !Number.isSafeInteger(bytes) ||
        bytes <= 0 ||
        !/^\d+$/.test(crc) ||
        Number(crc) > 0xffffffff ||
        !Array.isArray(pack.BundleFiles)
      )
        continue;
      const memberPaths = pack.BundleFiles.map(
        (file: { Name?: string } | null) => file?.Name,
      ).filter((path: unknown) => typeof path === 'string' && path);
      if (!memberPaths.length) continue;
      entries.push({
        path: `Bundle/${name}`,
        name,
        url: joinCatalogUrl(packRoot, name),
        bytes,
        crc,
        assetType: 'bundle',
        memberPaths,
      });
    }
  }
  if (entries.length) return entries;
  const list = Array.isArray(obj?.BundleFiles)
    ? obj.BundleFiles
    : Array.isArray(obj?.assets)
      ? obj.assets
      : [];
  for (const item of list) {
    const name = String(
      item?.Name ??
        item?.name ??
        String(item?.path ?? '')
          .split('/')
          .at(-1) ??
        '',
    );
    const bytes = Number(item?.Size ?? item?.size ?? item?.bytes ?? 0);
    const crc = String(item?.Crc ?? item?.crc ?? item?.checksum?.value ?? '');
    if (!name || !bytes || !crc) continue;
    const url =
      typeof item?.url === 'string' && item.url
        ? item.url
        : joinCatalogUrl(resourceBaseUrl, `Android/${name}`);
    entries.push({
      path: String(item?.path ?? `Bundle/${name}`),
      name,
      url,
      bytes,
      crc,
      assetType: 'bundle',
      ...(Array.isArray(item?.member_paths)
        ? { memberPaths: item.member_paths.map(String) }
        : {}),
    });
  }
  return entries;
}

type CatalogOptions = DynamicBaImportOptions & {
  sharing?: { batch: BaCatalogBatch; recipe: BaLiveRecipe };
};

function fetchAssetCatalog(
  kind: 'media' | 'bundle',
  url: string,
  root: string,
  signal: AbortSignal,
  options: CatalogOptions,
) {
  const { fetchImpl, sharing } = options;
  const desktopFetch =
    options.desktopFetch ??
    (typeof window !== 'undefined'
      ? window.onlystoryDesktop?.fetchAllowlisted
      : undefined);
  const load = async (requestSignal: AbortSignal) => {
    const json = await fetchAllowlistedJson(
      url,
      fetchImpl,
      desktopFetch,
      requestSignal,
    );
    if (kind === 'bundle') return parseBaBundleCatalog(json, root, url);
    const entries = parseBaMediaCatalog(json, root);
    if (!entries.length)
      throw new Error(
        'The Blue Archive media catalog is empty or unsupported.',
      );
    return entries;
  };
  return sharing
    ? sharing.batch.read(
        kind,
        url,
        sharing.recipe,
        { fetchImpl, desktopFetch },
        signal,
        load,
      )
    : load(signal);
}

export async function fetchBaBundleCatalog(
  resourceBaseUrl: string,
  catalogUrl: string,
  signal: AbortSignal,
  options: CatalogOptions,
): Promise<BaCatalogEntry[]> {
  // Existing recipes store the individual-bundle index. Prefer the matching
  // patch index for those recipes while respecting custom catalog URLs.
  const legacy = joinCatalogUrl(
    resourceBaseUrl,
    'Android/bundleDownloadInfo.json',
  );
  const packing = joinCatalogUrl(
    resourceBaseUrl,
    'Android_PatchPack/BundlePackingInfo.json',
  );
  const candidates = catalogUrl === legacy ? [packing, legacy] : [catalogUrl];
  for (const url of candidates) {
    const entries = await fetchAssetCatalog(
      'bundle',
      url,
      resourceBaseUrl,
      signal,
      options,
    ).catch(() => []);
    signal.throwIfAborted();
    if (entries.length) return entries;
  }

  // Only reuse known ZIPs from this exact game version when its official
  // index has expired. Never combine packs from different revisions.
  if (catalogUrl !== legacy && catalogUrl !== packing) return [];
  const { characterPacks } = await import('./ba/character-packs');
  return characterPacks.filter(
    (pack) => new URL('../', pack.url).href === resourceBaseUrl + '/',
  );
}

// Decode only the columns Onlystory actually reads from metadata tables so
// insertions or shifts in unrelated columns never break live story discovery.
const METADATA_TABLE_FIELDS: Record<string, ReadonlySet<string>> = {
  ScenarioModeExcel: new Set([
    'ModeId',
    'ModeType',
    'SubType',
    'VolumeId',
    'ChapterId',
    'EpisodeId',
    'ExposedTime',
    'Hide',
    'Open',
    'FrontScenarioGroupId',
    'BackScenarioGroupId',
  ]),
  EventContentSeasonExcel: new Set([
    'EventContentId',
    'Name',
    'EventContentOpenTime',
  ]),
  EventContentScenarioExcel: new Set([
    'Id',
    'EventContentId',
    'Order',
    'ScenarioGroupId',
  ]),
  VideoExcel: new Set(['Id', 'VideoPath', 'SoundPath']),
  LocalizeExcel: new Set(['Key', 'Jp', 'En']),
};

function projectSchemaType(
  schema: BaSchema,
  typeName: string,
  allowedFields?: ReadonlySet<string>,
): BaSchema {
  const type = schema.types[typeName];
  if (!type || !allowedFields) return schema;
  const fields = type.fields.filter((f) => allowedFields.has(f.name));
  if (fields.length === type.fields.length) return schema;
  return {
    ...schema,
    types: {
      ...schema.types,
      [typeName]: { ...type, fields },
    },
  };
}

function readOptionalInt64VectorAt(
  blob: Uint8Array,
  fieldIndex: number,
): number[] | null | undefined {
  if (blob.byteLength < 8) return undefined;
  const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const root = v.getUint32(0, true);
  if (root < 4 || root + 4 > blob.byteLength) return undefined;
  const vt = root - v.getInt32(root, true);
  if (vt < 0 || vt + 4 > blob.byteLength) return undefined;
  const vtSize = v.getUint16(vt, true);
  const entry = 4 + fieldIndex * 2;
  if (entry + 2 > vtSize) return null; // absent in vtable
  const rel = v.getUint16(vt + entry, true);
  if (!rel) return null; // field omitted in this row
  const pos = root + rel;
  if (pos + 4 > blob.byteLength) return undefined;
  const start = pos + v.getUint32(pos, true);
  if (start < 0 || start + 4 > blob.byteLength) return undefined;
  const count = v.getUint32(start, true);
  if (count > 32 || start + 4 + count * 8 > blob.byteLength) return undefined;
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const id = Number(v.getBigInt64(start + 4 + i * 8, true));
    if (!Number.isSafeInteger(id) || id < 0) return undefined;
    values.push(id);
  }
  return values;
}

function decodeScenarioModes(
  db: { exec(sql: string): { columns: string[]; values: unknown[][] }[] },
  schema: BaSchema,
  groupRows: ReadonlyMap<number, unknown>,
  allowShiftProbe: boolean,
): Record<string, any>[] {
  const modeType = schema.types.ScenarioModeExcel;
  if (!modeType) return [];
  let rows: unknown[][];
  try {
    const res = db.exec(
      'SELECT Bytes FROM "ScenarioModeDBSchema" ORDER BY rowid',
    );
    if (!res.length) return [];
    rows = res[0].values;
  } catch {
    return [];
  }

  const baseFields = new Set(METADATA_TABLE_FIELDS.ScenarioModeExcel);
  baseFields.delete('BackScenarioGroupId');
  const baseSchema = projectSchemaType(schema, 'ScenarioModeExcel', baseFields);
  const backField = modeType.fields.find(
    (f) => f.name === 'BackScenarioGroupId',
  );
  const baseBackIndex = backField?.field.index ?? 18;

  // Decode base fields first so malformed rows never poison BackScenarioGroupId probing.
  const parsedRows: { blob: Uint8Array; row: Record<string, any> }[] = [];
  for (const [raw] of rows) {
    const blob = raw as Uint8Array;
    if (blob.byteLength < 8) continue;
    try {
      const row = decodeRow(blob, 'ScenarioModeExcel', baseSchema);
      if (!row.ModeId) continue;
      parsedRows.push({ blob, row });
    } catch {
      // Skip individual malformed rows rather than dropping the whole table.
    }
  }

  // Probe BackScenarioGroupId index (+0..+4) so inserted battle fields in newer
  // client updates do not break BackScenarioGroupId decoding or drop modes.
  let backIndex: number | null = null;
  const maxDelta = allowShiftProbe ? 4 : 0;
  for (let delta = 0; delta <= maxDelta; delta++) {
    const idx = baseBackIndex + delta;
    let valid = true;
    let sawVector = false;
    let matchedGroup = false;
    for (const { blob } of parsedRows) {
      const vec = readOptionalInt64VectorAt(blob, idx);
      if (vec === undefined) {
        valid = false;
        break;
      }
      if (vec && vec.length) {
        sawVector = true;
        if (vec.some((id) => groupRows.has(id))) matchedGroup = true;
      }
    }
    if (valid && (matchedGroup || (!sawVector && delta === 0))) {
      backIndex = idx;
      break;
    }
  }

  return parsedRows.map(({ blob, row }) => {
    const back =
      backIndex !== null ? readOptionalInt64VectorAt(blob, backIndex) : null;
    row.BackScenarioGroupId = Array.isArray(back) ? back : [];
    return row;
  });
}

function safeExecTable(
  db: { exec(sql: string): { columns: string[]; values: unknown[][] }[] },
  tableName: string,
  typeName: string,
  schema: BaSchema,
): Record<string, any>[] {
  if (!schema.types[typeName]) return [];
  const effective = projectSchemaType(
    schema,
    typeName,
    METADATA_TABLE_FIELDS[typeName],
  );
  let rows: unknown[][];
  try {
    const res = db.exec(`SELECT Bytes FROM "${tableName}" ORDER BY rowid`);
    if (!res.length) return [];
    rows = res[0].values;
  } catch {
    return [];
  }
  const decoded: Record<string, any>[] = [];
  for (const [blob] of rows) {
    try {
      decoded.push(decodeRow(blob as Uint8Array, typeName, effective));
    } catch {
      // Isolate individual row decode errors so other rows remain usable.
    }
  }
  return decoded;
}

// Preserve existing JP downloads while isolating Global files for the same group.
function liveBaPrefix(region: BaRegion, group: number) {
  return `/private/${region === 'gl' ? 'ba-gl' : 'ba-live'}/${group}`;
}

function cleanRuby(text: string): string {
  return text
    .replace(/\[ruby=[^\]]*\](.*?)\[\/ruby\]/g, '$1')
    .replace(/\[\/ruby\]/g, '');
}

function titleFromRows(rows: Record<string, any>[], fallback: string): string {
  for (const row of rows) {
    const script = String(row.ScriptKr ?? '');
    if (
      script.includes('#title;') &&
      typeof row.TextJp === 'string' &&
      row.TextJp.trim()
    ) {
      return cleanRuby(row.TextJp.trim()).replace(/;/g, ' · ');
    }
  }
  return fallback;
}

export interface BaDatabaseDiscoveryOptions {
  region?: BaRegion;
  schema?: BaSchema;
  keyHex?: string;
  readDatabaseKey?: (region: BaRegion) => Promise<string>;
  desktopFetch?: BaVersionCheckOptions['desktopFetch'];
  gameVersion?: string;
  existingIds?: ReadonlySet<string>;
  sourceKind?: 'ba-live' | 'ba-local';
  catalogUrls?: {
    resourceBaseUrl?: string;
    mediaCatalogUrl?: string;
    bundleCatalogUrl?: string;
    excelDbUrl?: string;
    excelDbBytes?: number;
    excelDbCrc?: string;
  };
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

async function resolveDatabaseKey(
  rawBytes: Uint8Array,
  region: BaRegion,
  options: BaDatabaseDiscoveryOptions,
): Promise<string> {
  const activeEndpoint = getActiveBaEndpoint(region);
  const configuredKey = options.keyHex ?? activeEndpoint.config.excelDbKey;
  // Never substitute bundled or remote keys for explicit overrides or custom endpoints.
  if (options.keyHex || activeEndpoint.source === 'custom')
    return configuredKey;

  const candidates = [
    ...new Set([configuredKey, ...BUNDLED_BA_DATABASE_KEYS[region]]),
  ];
  for (const candidate of candidates) {
    options.signal?.throwIfAborted();
    if (await canDecryptDatabase(rawBytes, candidate)) return candidate;
  }

  // Local folder imports stay strictly offline.
  if (options.sourceKind === 'ba-local') return configuredKey;

  // On future SQLCipher key rotations, query the allowlisted key pointer.
  try {
    let remoteKey: string | undefined;
    if (options.readDatabaseKey) {
      remoteKey = await options.readDatabaseKey(region);
    } else {
      const desktop =
        options.desktopFetch ??
        (typeof window !== 'undefined'
          ? window.onlystoryDesktop?.fetchAllowlisted
          : undefined);
      if (desktop) {
        options.signal?.throwIfAborted();
        const res = await desktop(baSqlCipherKeyUrl(region), { maxBytes: 256 });
        options.signal?.throwIfAborted();
        remoteKey = parseBaSqlCipherKey(res.bytes);
      }
    }
    if (
      remoteKey &&
      /^[a-f0-9]{64}$/i.test(remoteKey) &&
      (await canDecryptDatabase(rawBytes, remoteKey))
    ) {
      return remoteKey.toLowerCase();
    }
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      (error as { name?: string }).name === 'AbortError'
    )
      throw error;
  }
  return configuredKey;
}

export interface BaDatabaseDiscoveryResult {
  mediaTables: NonNullable<BaLiveRecipe['cachedTables']>;
  episodes: Episode[];
  recipes: Record<string, BaLiveRecipe>;
  totalGroupsInDb: number;
  skippedEmptyGroups: string[];
  newEventCount: number;
}

async function buildBaDiscoveryFromTables(params: {
  eventPairs: Map<number, number>;
  videos: Record<string, any>[];
  groupRows: ReadonlyMap<number, Record<string, any>[]>;
  allGroupIds: ReadonlySet<number>;
  characters: Record<string, any>[];
  localize: ReadonlyMap<number, string>;
  captionEnglish?: Record<number, string>;
  modes: Record<string, any>[];
  eventSeasons: Record<string, any>[];
  eventScenarios: Record<string, any>[];
  backgrounds: Record<string, any>[];
  bgm: Record<string, any>[];
  transitions: Record<string, any>[];
  totalGroupsInDb: number;
  region: BaRegion;
  schema: BaSchema;
  sourceKind: 'ba-live' | 'ba-local';
  existingIds: ReadonlySet<string>;
  discoveredAt: string;
  gameVersion?: string;
  catalogUrls?: BaDatabaseDiscoveryOptions['catalogUrls'];
}): Promise<BaDatabaseDiscoveryResult> {
  const {
    groupRows,
    allGroupIds,
    characters,
    localize,
    modes,
    eventSeasons,
    eventScenarios,
    eventPairs,
    videos,
    backgrounds,
    bgm,
    transitions,
    totalGroupsInDb,
    region,
    schema,
    sourceKind,
    existingIds,
    discoveredAt,
    gameVersion,
    catalogUrls,
  } = params;
  const loc = (key: string) => localize.get(scriptNameHash(key)) ?? '';

  const discovered = new Map<
    number,
    {
      group: number;
      collectionId: string;
      story: string;
      title: string;
      category: Episode['category'];
      order: number;
      date: string;
    }
  >();

  // 1. Main & Group stories from ScenarioModeDBSchema
  for (const mode of modes) {
    if (mode.Hide || !mode.Open) continue;
    const modeType = String(mode.ModeType ?? '');
    const subType = String(mode.SubType ?? '');
    const front: number[] = Array.isArray(mode.FrontScenarioGroupId)
      ? mode.FrontScenarioGroupId.map(Number)
      : [];
    const back: number[] = Array.isArray(mode.BackScenarioGroupId)
      ? mode.BackScenarioGroupId.map(Number)
      : [];
    const groups = [...front, ...back].filter(
      (g) => g > 0 && allGroupIds.has(g),
    );
    if (!groups.length) continue;

    let category: Episode['category'] | null = null;
    let collectionId = '';
    let storyTitle = '';
    let episodeTitle = '';
    if (modeType === 'Main' || modeType === 'Prologue') {
      category = 'Main story';
      collectionId = `ba-${region}-main-vol-${mode.VolumeId ?? 0}-ch-${mode.ChapterId ?? 0}`;
      storyTitle =
        loc(`Main_Chapter_Title_${mode.VolumeId}_${mode.ChapterId}`) ||
        loc(`Main_Volume_Title_${mode.VolumeId}`) ||
        `Main Vol.${mode.VolumeId ?? 0} Ch.${mode.ChapterId ?? 0}`;
      episodeTitle =
        loc(
          `Main_Episode_Title_${mode.VolumeId}_${mode.ChapterId}_${mode.EpisodeId}`,
        ) || `Episode ${mode.EpisodeId ?? 1}`;
    } else if (modeType === 'Sub' && subType === 'Club') {
      category = 'Group story';
      collectionId = `ba-${region}-group-${mode.VolumeId ?? 0}`;
      storyTitle =
        loc(`Sub_Volume_Title_${mode.VolumeId}`) ||
        `Group Story ${mode.VolumeId ?? 0}`;
      episodeTitle =
        loc(
          `Sub_Episode_Title_${mode.VolumeId}_${mode.ChapterId}_${mode.EpisodeId}`,
        ) || `Episode ${mode.EpisodeId ?? 1}`;
    }
    if (!category) continue;
    const date =
      typeof mode.ExposedTime === 'string' && mode.ExposedTime.length >= 10
        ? mode.ExposedTime.slice(0, 10)
        : '';
    groups.forEach((group, idx) => {
      if (discovered.has(group)) return;
      const rows = groupRows.get(group) ?? [];
      discovered.set(group, {
        group,
        collectionId,
        story: storyTitle,
        title: titleFromRows(
          rows,
          groups.length > 1 ? `${episodeTitle} (${idx + 1})` : episodeTitle,
        ),
        category: category!,
        order: Number(mode.EpisodeId ?? idx + 1) * 10 + idx,
        date,
      });
    });
  }

  // 2. Event stories from EventContentScenarioDBSchema + EventContentSeasonDBSchema
  const seasonById = new Map<number, Record<string, any>>();
  for (const season of eventSeasons) {
    const id = Number(season.EventContentId);
    if (id && !seasonById.has(id)) seasonById.set(id, season);
  }
  const eventOrderCounters = new Map<number, number>();
  for (const sc of eventScenarios) {
    const eventId = Number(sc.EventContentId);
    const groupIds: number[] = Array.isArray(sc.ScenarioGroupId)
      ? sc.ScenarioGroupId.map(Number)
      : Number(sc.ScenarioGroupId)
        ? [Number(sc.ScenarioGroupId)]
        : [];
    if (groupIds.length === 2) eventPairs.set(groupIds[0], groupIds[1]);
    const season = seasonById.get(eventId);
    const date =
      typeof season?.EventContentOpenTime === 'string' &&
      season.EventContentOpenTime.length >= 10
        ? season.EventContentOpenTime.slice(0, 10)
        : '';
    const eventTitle =
      loc(season?.Name || `Event_Name_${eventId}`) ||
      loc(`EventContent_Name_${eventId}`) ||
      `Event ${eventId}`;
    for (const group of groupIds) {
      if (!group || !allGroupIds.has(group) || discovered.has(group)) continue;
      const nextOrder = (eventOrderCounters.get(eventId) ?? 0) + 1;
      eventOrderCounters.set(eventId, nextOrder);
      const rows = groupRows.get(group) ?? [];
      discovered.set(group, {
        group,
        collectionId: `ba-${region}-event-${eventId}`,
        story: eventTitle,
        title: titleFromRows(rows, `Episode ${nextOrder}`),
        category: 'Event',
        order: nextOrder,
        date,
      });
    }
  }

  // 3. Fallback: any remaining ScenarioScript groups not yet mapped by metadata tables
  for (const [group, rows] of groupRows) {
    if (discovered.has(group)) continue;
    const collectionBucket = Math.floor(group / 1000);
    discovered.set(group, {
      group,
      collectionId: `ba-${region}-discovered-${collectionBucket}`,
      story: `Blue Archive Collection ${collectionBucket}`,
      title: titleFromRows(rows, `Story ${group}`),
      // Preserve direct links to unmapped scripts without inventing events.
      category: 'Unclassified',
      order: group % 1000,
      date: '',
    });
  }

  const episodes: Episode[] = [];
  const recipes: Record<string, BaLiveRecipe> = {};

  const sharedCharacters = { DataList: characters };
  const sharedTables = {
    videos,
    backgrounds,
    bgm,
    transitions,
    cutsceneCaptions: timelineCaptions(
      loc,
      (key) => params.captionEnglish?.[scriptNameHash(key)],
    ),
  };

  for (const item of discovered.values()) {
    const episodeId = `ba-${region}-${item.group}`;
    // Join the opening and continuation before filtering existing stories.
    if (existingIds.has(episodeId) && item.category !== 'Event') continue;
    const rows = groupRows.get(item.group);
    if (!rows) continue;
    const textRows = rows.filter(
      (r) => typeof r.TextJp === 'string' && r.TextJp.trim().length > 0,
    ).length;
    const prefix = liveBaPrefix(region, item.group);
    const contentUrl = `${prefix}/chapter.json`;
    const sceneUrl = `${prefix}/scene.json`;
    const episode: Episode = {
      id: episodeId,
      game: 'ba',
      story: item.story,
      title: item.title,
      description: `${textRows} passages · ${sourceKind === 'ba-local' ? 'Local folder import' : 'Live catalog discovery'}`,
      category: item.category,
      order: item.order,
      date: item.date,
      minutes: Math.max(1, Math.ceil(textRows / 25)),
      availability: 'remote',
      capabilities: [
        'Original Japanese text',
        'Original backgrounds',
        'BGM & sound effects',
      ],
      origin: 'game',
      acquisition: 'ba-live-v1',
      userDiscovered: true,
      dynamicSource: {
        kind: sourceKind,
        discoveredAt,
        version: gameVersion ?? schema.gameVersion,
      },
      textLocales: ['ja'],
      collectionId: item.collectionId,
      entryNodeId: `${item.group}:0`,
      content: {
        url: contentUrl,
        count: textRows,
        format: 'ba-text-v1',
        sceneUrl,
      },
      renderer: {
        id: 'ba-scene',
        payload: null,
      },
      assets: [contentUrl, sceneUrl],
      nodes: [],
    };
    episodes.push(episode);

    recipes[episodeId] = {
      kind: sourceKind,
      episodeId,
      group: item.group,
      region,
      gameVersion: gameVersion ?? schema.gameVersion,
      resourceBaseUrl: catalogUrls?.resourceBaseUrl,
      mediaCatalogUrl: catalogUrls?.mediaCatalogUrl,
      bundleCatalogUrl: catalogUrls?.bundleCatalogUrl,
      excelDbUrl: catalogUrls?.excelDbUrl,
      excelDbBytes: catalogUrls?.excelDbBytes,
      excelDbCrc: catalogUrls?.excelDbCrc,
      schemaVersion: schema.gameVersion,
      contentUrl,
      sceneUrl,
      cachedSource: {
        GroupId: item.group,
        content: rows,
      },
      cachedCharacters: sharedCharacters,
      cachedTables: sharedTables,
    };
  }

  const skippedEmptyGroups: string[] = [];
  const readable = await removeEmptyBaGroups(
    episodes,
    recipes,
    skippedEmptyGroups,
  );
  const fresh = joinEventChapters(readable, recipes, eventPairs).filter(
    (episode) => {
      if (!existingIds.has(episode.id)) return true;
      delete recipes[episode.id];
      return false;
    },
  );
  if (region === 'gl') {
    const { setGlobalLanguages } = await import('./ba/live-english');
    await setGlobalLanguages(fresh, recipes);
  }
  return {
    episodes: fresh,
    recipes,
    mediaTables: sharedTables,
    totalGroupsInDb,
    skippedEmptyGroups,
    newEventCount: new Set(fresh.map((e) => e.collectionId)).size,
  };
}

/**
 * Decrypt (if SQLCipher-encrypted) and inspect a BA `ExcelDB.db` locally to
 * discover new Main, Group, and Event stories, returning Episode records and
 * dynamic recipes ready to merge into the Dynamic User Catalog.
 */
export async function discoverBaStoriesFromDatabase(
  rawBytes: Uint8Array,
  options: BaDatabaseDiscoveryOptions = {},
): Promise<BaDatabaseDiscoveryResult> {
  const region = options.region ?? 'jp';
  const activeSchema = getActiveBaSchema(region);
  const schema =
    options.schema ??
    (region === 'gl' && activeSchema.source === 'bundled'
      ? globalMediaSchema(activeSchema.schema)
      : activeSchema.schema);
  const sourceKind = options.sourceKind ?? 'ba-live';
  const existingIds = options.existingIds ?? builtInEpisodeIds;
  const discoveredAt = new Date().toISOString();

  options.onProgress?.('Decrypting Blue Archive database…');
  const activeEndpoint = getActiveBaEndpoint(region);
  const keyHex = await resolveDatabaseKey(rawBytes, region, options);
  options.signal?.throwIfAborted();
  let plain: Uint8Array;
  try {
    plain = await decryptDatabase(rawBytes, keyHex, () =>
      options.signal?.throwIfAborted(),
    );
  } catch (error) {
    if (
      sourceKind === 'ba-live' &&
      activeEndpoint.source === 'bundled' &&
      !options.keyHex &&
      error instanceof Error &&
      /authentication failed at page 1\b/i.test(error.message)
    ) {
      const label = options.gameVersion ? ` for ${options.gameVersion}` : '';
      throw new Error(
        `Blue Archive updated its database encryption key${label}. Sync again later once the updated key is available, or import a custom endpoint config.`,
      );
    }
    throw error;
  }
  options.signal?.throwIfAborted();
  const SQL = await loadSqlJs();
  const db = new SQL.Database(plain);

  try {
    options.onProgress?.('Scanning stories in ExcelDB…');
    // Read all ScenarioScript groups and rows
    const groupRows = new Map<number, Record<string, any>[]>();
    const stmt = db.prepare(
      'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY GroupId, rowid',
    );
    try {
      let rowsRead = 0;
      while (stmt.step()) {
        // Let the UI paint progress and process Cancel during large imports.
        if (options.signal && ++rowsRead % 4096 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          options.signal.throwIfAborted();
        }
        const [groupIdRaw, blob] = stmt.get();
        const groupId = Number(groupIdRaw);
        const row = decodeRow(
          blob as Uint8Array,
          'ScenarioScriptExcel',
          schema,
        );
        if (row.TeenMode) continue;
        let list = groupRows.get(groupId);
        if (!list) {
          list = [];
          groupRows.set(groupId, list);
        }
        list.push(row);
      }
    } finally {
      stmt.free();
    }

    const characters = safeExecTable(
      db,
      'ScenarioCharacterNameDBSchema',
      'ScenarioCharacterNameExcel',
      schema,
    );
    const localizeRows = safeExecTable(
      db,
      'LocalizeDBSchema',
      'LocalizeExcel',
      schema,
    );
    const localize = new Map<number, string>();
    const captionEnglish: Record<number, string> = {};
    const captionIds = new Set(captionKeys.map(scriptNameHash));
    for (const row of localizeRows) {
      if (typeof row.Key === 'number' && typeof row.Jp === 'string') {
        localize.set(row.Key, row.Jp);
        if (row.En && captionIds.has(row.Key)) captionEnglish[row.Key] = row.En;
      }
    }

    const modes = decodeScenarioModes(
      db,
      schema,
      groupRows,
      activeSchema.source === 'bundled' && !options.schema,
    );
    const eventSeasons = safeExecTable(
      db,
      'EventContentSeasonDBSchema',
      'EventContentSeasonExcel',
      schema,
    );
    const eventScenarios = safeExecTable(
      db,
      'EventContentScenarioDBSchema',
      'EventContentScenarioExcel',
      schema,
    );
    const videos = safeExecTable(
      db,
      'VideoDBSchema',
      'VideoExcel',
      videoSchema(schema, region === 'gl'),
    );
    const backgrounds = safeExecTable(
      db,
      'ScenarioBGNameDBSchema',
      'ScenarioBGNameExcel',
      schema,
    );
    const bgm = safeExecTable(db, 'BGMDBSchema', 'BGMExcel', schema).map(
      globalTrack,
    );
    const transitions = safeExecTable(
      db,
      'ScenarioTransitionDBSchema',
      'ScenarioTransitionExcel',
      schema,
    );

    // Story stages record their before/after scripts separately. Accept
    // only singleton vectors and require adjacent scripts from the same event
    // with a title on the opening alone when applying this metadata.
    const eventPairs = new Map<number, number>();
    try {
      const stages = db.exec('SELECT Bytes FROM EventContentStageDBSchema');
      for (const [blob] of stages[0]?.values ?? []) {
        const front = readOptionalInt64VectorAt(blob as Uint8Array, 21);
        const back = readOptionalInt64VectorAt(blob as Uint8Array, 22);
        if (front?.length === 1 && back?.length === 1)
          eventPairs.set(front[0], back[0]);
      }
    } catch {
      // Some local databases omit stages. Scenario metadata remains available.
    }
    return buildBaDiscoveryFromTables({
      groupRows,
      allGroupIds: new Set(groupRows.keys()),
      characters,
      localize,
      captionEnglish,
      modes,
      eventSeasons,
      eventScenarios,
      eventPairs,
      videos,
      backgrounds,
      bgm,
      transitions,
      totalGroupsInDb: groupRows.size,
      region,
      schema,
      sourceKind,
      existingIds,
      discoveredAt,
      gameVersion: options.gameVersion,
      catalogUrls: options.catalogUrls,
    });
  } finally {
    db.close();
  }
}

export interface BaLiveSyncOptions extends BaVersionCheckOptions {
  force?: boolean;
  /** Optional pre-fetched version check result to avoid a duplicate serverInfo request. */
  versionCheck?: BaCatalogVersionCheck;
  readCatalogAsset?: (
    spec: DesktopCatalogAssetSpec,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  extractBaCatalog?: (
    request: DesktopBaCatalogExtractionRequest,
  ) => Promise<DesktopBaCatalogExtractionResult>;
  readDatabaseKey?: (region: BaRegion) => Promise<string>;
  onProgress?: (message: string) => void;
}

export interface BaLiveSyncResult {
  skipped: boolean;
  upToDate: boolean;
  version: string;
  discoveredEpisodes: number;
  discoveredEvents: number;
  totalUserEpisodes: number;
  syncedAt: string;
}

// Discovery is read-only. The supplemental Global scan must never add Global
// library entries or replace the selected JP version and media roots.
async function readLiveDiscovery(
  options: BaLiveSyncOptions,
  check: BaCatalogVersionCheck,
  existingIds: Set<string>,
  refreshMediaTables = false,
) {
  const region = options.region ?? 'jp';
  const syncedAt = new Date().toISOString();
  options.onProgress?.('Fetching Blue Archive TableCatalog…');
  let tableCatalogJson;
  try {
    tableCatalogJson = await fetchAllowlistedJson(
      check.tableCatalogUrl,
      options.fetchImpl,
      options.desktopFetch,
      options.signal,
      region,
    );
  } catch (error) {
    // A published version may precede access to its patch CDN. Never
    // substitute a snapshot after a verification, database or import error.
    const endpoint = getActiveBaEndpoint(region);
    if (
      region !== 'jp' ||
      endpoint.source !== 'bundled' ||
      check.resourceBaseUrl === jpSnapshot.resourceBaseUrl ||
      !isMissingBaMetadata(error)
    )
      throw error;
    return undefined;
  }
  const tableEntries = parseBaTableCatalog(
    tableCatalogJson,
    check.resourceBaseUrl,
  );
  const excelEntry = tableEntries.find(
    (entry) =>
      entry.name.toLowerCase() === 'exceldb.db' ||
      entry.path.toLowerCase().endsWith('/exceldb.db'),
  );
  if (!excelEntry) {
    throw new Error('TableCatalog does not contain ExcelDB.db.');
  }

  const excelSpec: DesktopCatalogAssetSpec = {
    url: excelEntry.url,
    bytes: excelEntry.bytes,
    crc: excelEntry.crc,
    sha256: pinnedDatabaseSha256(excelEntry.url),
    filename: 'ExcelDB.db',
  };
  const catalogUrls = {
    resourceBaseUrl: check.resourceBaseUrl,
    mediaCatalogUrl: check.mediaCatalogUrl,
    bundleCatalogUrl: check.bundleCatalogUrl,
    excelDbUrl: excelEntry.url,
    excelDbBytes: excelEntry.bytes,
    excelDbCrc: excelEntry.crc,
  };

  // On Desktop Electron, stream-decrypt and query ExcelDB.db directly in the
  // main process via native node:sqlite so the 230–330 MB database never enters
  // renderer RAM, IPC buffers, or the sql.js WASM heap.
  const nativeExtractor =
    options.extractBaCatalog ??
    (!options.readCatalogAsset &&
    !options.fetchImpl &&
    !options.readDatabaseKey &&
    !options.desktopFetch &&
    typeof window !== 'undefined'
      ? window.onlystoryDesktop?.extractBaCatalog
      : undefined);

  let discovered: BaDatabaseDiscoveryResult;
  if (nativeExtractor) {
    options.onProgress?.('Scanning stories in ExcelDB…');
    const activeEndpoint = getActiveBaEndpoint(region);
    const activeSchema = getActiveBaSchema(region);
    const schema =
      region === 'gl' && activeSchema.source === 'bundled'
        ? globalMediaSchema(activeSchema.schema)
        : activeSchema.schema;
    const configuredKey = activeEndpoint.config.excelDbKey;
    const isCustomEndpoint = activeEndpoint.source === 'custom';
    const keyCandidates = isCustomEndpoint
      ? [configuredKey]
      : [...new Set([configuredKey, ...BUNDLED_BA_DATABASE_KEYS[region]])];
    const groupPrefix = `ba-${region}-`;
    // A joined continuation no longer has its own card. The native path
    // skips existing openers, so also skip their already-included scripts.
    const existingGroups: number[] = [];
    for (const ep of getUserCatalogSnapshot().episodes) {
      if (
        ep.id.startsWith(groupPrefix) &&
        ep.content?.continuation &&
        existingIds.has(ep.id)
      )
        existingGroups.push(ep.content.continuation.group);
    }
    for (const id of existingIds) {
      if (!id.startsWith(groupPrefix)) continue;
      const num = Number(id.slice(groupPrefix.length));
      if (Number.isSafeInteger(num) && num >= 0) existingGroups.push(num);
    }

    let extracted: DesktopBaCatalogExtractionResult;
    try {
      extracted = await nativeExtractor({
        spec: excelSpec,
        region,
        keyCandidates,
        allowRemoteKey: !isCustomEndpoint,
        schema: videoSchema(schema, region === 'gl'),
        refreshMediaTables,
        allowShiftProbe: activeSchema.source === 'bundled',
        existingGroups,
      });
    } catch (error) {
      if (
        !isCustomEndpoint &&
        error instanceof Error &&
        /authentication failed at page 1\b/i.test(error.message)
      ) {
        const label = check.latestVersion ? ` for ${check.latestVersion}` : '';
        throw new Error(
          `Blue Archive updated its database encryption key${label}. Sync again later once the updated key is available, or import a custom endpoint config.`,
        );
      }
      throw error;
    }
    options.signal?.throwIfAborted();

    discovered = await buildBaDiscoveryFromTables({
      groupRows: new Map(extracted.groupRows),
      allGroupIds: new Set(extracted.allGroupIds),
      characters: extracted.characters,
      localize: new Map(extracted.localizeEntries),
      captionEnglish: extracted.captionEnglish,
      modes: extracted.modes,
      eventSeasons: extracted.eventSeasons,
      eventScenarios: extracted.eventScenarios,
      backgrounds: extracted.backgrounds,
      bgm: extracted.bgm.map(globalTrack),
      videos: extracted.videos ?? [],
      eventPairs: new Map(extracted.eventPairs),
      transitions: extracted.transitions,
      totalGroupsInDb: extracted.totalGroupsInDb,
      region,
      schema,
      sourceKind: 'ba-live',
      existingIds,
      discoveredAt: syncedAt,
      gameVersion: check.latestVersion,
      catalogUrls,
    });
  } else {
    options.onProgress?.('Downloading verified ExcelDB.db…');
    const reader =
      options.readCatalogAsset ??
      (typeof window !== 'undefined'
        ? window.onlystoryDesktop?.readCatalogAsset
        : undefined);
    let excelBytes: Uint8Array;
    if (reader) {
      excelBytes = await reader(excelSpec);
    } else if (options.fetchImpl) {
      const res = await options.fetchImpl(excelEntry.url, {
        credentials: 'omit',
        signal: options.signal,
      });
      if (!res.ok) throw new Error(`ExcelDB fetch failed (${res.status})`);
      excelBytes = new Uint8Array(await res.arrayBuffer());
    } else {
      throw new Error(
        'Connect to an Onlystory library server or use the desktop app to download ExcelDB.db.',
      );
    }

    options.signal?.throwIfAborted();
    discovered = await discoverBaStoriesFromDatabase(excelBytes, {
      region,
      gameVersion: check.latestVersion,
      existingIds,
      sourceKind: 'ba-live',
      readDatabaseKey: options.readDatabaseKey,
      desktopFetch: options.desktopFetch,
      signal: options.signal,
      catalogUrls,
      onProgress: options.onProgress,
    });
  }

  options.signal?.throwIfAborted();
  return discovered;
}

type PendingBaStories = Pick<BaDatabaseDiscoveryResult, 'episodes' | 'recipes'>;

function needsJapanEnglish(recipe?: DynamicRecipeRecord) {
  return (
    (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local') &&
    recipe.region === 'jp' &&
    !!recipe.cachedSource &&
    !recipe.englishVerified
  );
}

export function hasPendingJapanTranslations() {
  return Object.values(getUserCatalogSnapshot().recipes).some(
    (recipe) => needsJapanEnglish(recipe) || needsChinese(recipe),
  );
}

// Only JP live sync can fetch extra data. Folder imports and Global sync
// can still pair both regions from rows already available on the device.
async function addJapanTranslations(
  pending: PendingBaStories,
  options?: BaLiveSyncOptions,
) {
  const current = getUserCatalogSnapshot();
  const recipes = { ...current.recipes, ...pending.recipes };
  const allowChinese =
    !!options && getActiveBaEndpoint('jp').source === 'bundled';
  const candidate = (ep: Episode) =>
    needsJapanEnglish(recipes[ep.id]) ||
    (allowChinese && needsChinese(recipes[ep.id]));
  const previous = current.episodes.filter(candidate).map((ep) => ({ ...ep }));
  const fresh = pending.episodes.filter(candidate);
  const candidates = [...previous, ...fresh];
  if (!candidates.length) return { upgrades: [], englishCatalog: undefined };
  const { attachJapanEnglish } = await import('./ba/live-english');
  await attachJapanEnglish(candidates, recipes, {
    episodes: [...current.episodes, ...pending.episodes],
    recipes,
  });
  let englishCatalog = fresh.length
    ? undefined
    : current.syncState.ba?.englishCatalog;
  if (
    options &&
    candidates.some((ep) => needsJapanEnglish(recipes[ep.id])) &&
    getActiveBaEndpoint('jp').source === 'bundled' &&
    getActiveBaEndpoint('gl').source === 'bundled'
  ) {
    options.onProgress?.('Checking Global English translations…');
    const globalOptions = {
      ...options,
      region: 'gl' as const,
      onProgress: undefined,
    };
    try {
      const check = await checkBaCatalogVersion(globalOptions);
      const key = JSON.stringify([
        check.latestVersion,
        check.resourceBaseUrl,
        getActiveBaSchema('gl').schema.gameVersion,
      ]);
      if (options.force || key !== englishCatalog) {
        const global = await readLiveDiscovery(globalOptions, check, new Set());
        if (global) {
          await attachJapanEnglish(candidates, recipes, global);
          englishCatalog = key;
        }
      }
    } catch (error) {
      // Unavailable Global data must not block JP. Keep the prior marker
      // so the next sync retries even if the JP version is unchanged.
      options.signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
    }
    options.signal?.throwIfAborted();
  }
  if (allowChinese && candidates.some((ep) => needsChinese(recipes[ep.id]))) {
    options.onProgress?.('Checking mainland Simplified Chinese translations…');
    try {
      const db = await readChineseDatabase(options);
      await attachJapanChinese(candidates, recipes, db, options.signal);
    } catch (error) {
      // Leave unchecked scripts eligible for retry, independently of Global.
      options.signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
    }
    options.signal?.throwIfAborted();
  }
  for (const ep of candidates) {
    const recipe = recipes[ep.id];
    if (
      (recipe.kind === 'ba-live' || recipe.kind === 'ba-local') &&
      recipe !== current.recipes[ep.id]
    )
      pending.recipes[ep.id] = recipe;
  }
  return {
    upgrades: previous.filter(
      (ep) => recipes[ep.id] !== current.recipes[ep.id],
    ),
    englishCatalog,
  };
}

/**
 * Blue Archive discovery using desktop or library-server transport.
 * Checks version first via checkBaCatalogVersion() and skips re-downloading
 * ExcelDB.db when unchanged unless `force: true`.
 */
export async function syncBaLiveCatalog(
  options: BaLiveSyncOptions = {},
): Promise<BaLiveSyncResult> {
  const region = options.region ?? 'jp';
  let check = options.versionCheck;
  if (!check) {
    options.onProgress?.('Checking Blue Archive catalog version…');
    check = await checkBaCatalogVersion(options);
  }
  options.signal?.throwIfAborted();
  const syncedAt = new Date().toISOString();
  const currentBaCount = getUserCatalogSnapshot().episodes.filter(
    (ep) => ep.game === 'ba',
  ).length;

  const stale = staleBaRecipes(region, check.resourceBaseUrl);
  if (check.upToDate && !options.force && !stale.length) {
    const previous = getUserCatalogSnapshot().syncState.ba;
    let skipped = true;
    if (region === 'jp' && previous && hasPendingJapanTranslations()) {
      const pending: PendingBaStories = { episodes: [], recipes: {} };
      const { upgrades, englishCatalog } = await addJapanTranslations(
        pending,
        options,
      );
      options.signal?.throwIfAborted();
      if (upgrades.length || englishCatalog !== previous.englishCatalog) {
        skipped = false;
        await upsertUserCatalog({
          episodes: upgrades,
          recipes: pending.recipes,
          syncState: { ba: { ...previous, englishCatalog } },
        });
      }
    }
    return {
      skipped,
      upToDate: true,
      version: check.latestVersion,
      discoveredEpisodes: 0,
      discoveredEvents: 0,
      totalUserEpisodes: currentBaCount,
      syncedAt: getUserCatalogSnapshot().syncState.ba?.lastSyncedAt ?? syncedAt,
    };
  }

  const catalog = getUserCatalogSnapshot();
  const existingIds = new Set([
    ...builtInEpisodeIds,
    ...catalog.episodes.map((ep) => ep.id),
  ]);
  // A later Global release can fill missing translations for known groups.
  // Keep the normal fast path for chapters which already have English.
  const recheck = new Map<string, Episode>();
  if (region === 'gl') {
    for (const episode of catalog.episodes) {
      const recipe = catalog.recipes[episode.id];
      if (
        recipe?.kind === 'ba-live' &&
        recipe.region === 'gl' &&
        !builtInEpisodeIds.has(episode.id) &&
        !recipe.englishVerified
      ) {
        existingIds.delete(episode.id);
        recheck.set(episode.id, episode);
      }
    }
  }
  const discovered = await readLiveDiscovery(
    options,
    check,
    existingIds,
    stale.length > 0,
  );
  if (!discovered) {
    return syncBaLiveCatalog({
      ...options,
      versionCheck: catalogVersion(
        getActiveBaEndpoint(region).config,
        jpSnapshot,
      ),
    });
  }
  const upgrades: Episode[] = [];
  if (recheck.size) {
    discovered.episodes = discovered.episodes.filter((episode) => {
      const previous = recheck.get(episode.id);
      if (!previous) return true;
      const prior = catalog.recipes[episode.id];
      const next = discovered.recipes[episode.id];
      const rows = next.cachedSource?.content;
      const old = prior?.kind === 'ba-live' && prior.cachedSource?.content;
      // Never move a saved row or change the branch under an installed scene.
      if (
        next.englishVerified &&
        previous.content?.url === episode.content?.url &&
        rows &&
        (!old ||
          (old.length === rows.length &&
            old.every(
              (r, i) =>
                r.TextJp === rows[i].TextJp &&
                r.ScriptKr === rows[i].ScriptKr &&
                r.SelectionGroup === rows[i].SelectionGroup,
            )))
      ) {
        upgrades.push({ ...previous, textLocales: episode.textLocales });
      } else delete discovered.recipes[episode.id];
      return false;
    });
    discovered.newEventCount = new Set(
      discovered.episodes.map((e) => e.collectionId),
    ).size;
  }
  for (const recipe of stale)
    discovered.recipes[recipe.episodeId] ??= {
      ...recipe,
      cachedTables: discovered.mediaTables,
    };
  const translations = await addJapanTranslations(
    discovered,
    region === 'jp' ? options : undefined,
  );
  options.signal?.throwIfAborted();
  const totalUserEpisodes =
    getUserCatalogSnapshot().episodes.filter((ep) => ep.game === 'ba').length +
    discovered.episodes.length;
  // Commit the new version and its rows together, with one IndexedDB write.
  await upsertUserCatalog({
    episodes: [...discovered.episodes, ...upgrades, ...translations.upgrades],
    recipes: discovered.recipes,
    builtInIds: builtInEpisodeIds,
    syncState: {
      ba: {
        region,
        englishCatalog: translations.englishCatalog,
        lastSyncedAt: syncedAt,
        version: check.latestVersion,
        catalogUrl: check.tableCatalogUrl,
        discoveredCount: totalUserEpisodes,
        schemaVersion: getActiveBaSchema(region).schema.gameVersion,
        resourceBaseUrl: check.resourceBaseUrl,
        tableCatalogUrl: check.tableCatalogUrl,
        mediaCatalogUrl: check.mediaCatalogUrl,
        bundleCatalogUrl: check.bundleCatalogUrl,
      },
    },
  });

  return {
    skipped: false,
    upToDate: false,
    version: check.latestVersion,
    discoveredEpisodes: discovered.episodes.length,
    discoveredEvents: discovered.newEventCount,
    totalUserEpisodes,
    syncedAt,
  };
}

// --- On-Demand BA Asset Planner ---

type TableRow = Record<string, unknown>;
const numericTableCaches = {
  Name: new WeakMap<TableRow[], Map<number, TableRow>>(),
  Id: new WeakMap<TableRow[], Map<number, TableRow>>(),
};

function getNumericTableIndex(
  rows: TableRow[] | undefined,
  keyField: 'Name' | 'Id',
  reuseTableIndexes: boolean,
): Map<number, TableRow> {
  if (!rows?.length) return new Map();
  const cache = numericTableCaches[keyField];
  const cached = reuseTableIndexes && cache.get(rows);
  if (cached) return cached;
  const index = new Map<number, TableRow>();
  for (const row of rows) {
    const key = row[keyField];
    if (typeof key === 'number') index.set(key, row);
  }
  if (reuseTableIndexes) cache.set(rows, index);
  return index;
}

function normalizeAssetKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

function findMediaEntry(
  byPath: Map<string, BaCatalogEntry>,
  byName: Map<string, BaCatalogEntry>,
  candidates: string[],
): BaCatalogEntry | undefined {
  for (const candidate of candidates) {
    const norm = normalizeAssetKey(candidate);
    if (byPath.has(norm)) return byPath.get(norm);
    if (byPath.has(`media/${norm}`)) return byPath.get(`media/${norm}`);
    if (byPath.has(`media/gamedata/${norm}`))
      return byPath.get(`media/gamedata/${norm}`);
    if (byPath.has(`media/prologue/${norm}`))
      return byPath.get(`media/prologue/${norm}`);
    const base = norm.split('/').at(-1);
    if (base && byName.has(base)) return byName.get(base);
  }
  return undefined;
}

const indexMedia = catalogIndex((mediaCatalog) => {
  const mediaByPath = new Map<string, BaCatalogEntry>();
  const mediaByName = new Map<string, BaCatalogEntry>();
  for (const entry of mediaCatalog) {
    mediaByPath.set(normalizeAssetKey(entry.path), entry);
    mediaByName.set(entry.name.toLowerCase(), entry);
  }

  return { mediaByPath, mediaByName };
});

/**
 * Pure on-demand BA asset planner. Resolves a discovered chapter's referenced
 * backgrounds, Spine character bundles, BGM, SE, and voice packs dynamically
 * from MediaCatalog + bundleDownloadInfo by Unity asset path/name.
 */
export function planBaChapterAssets(params: {
  group: number;
  region?: BaRegion;
  gameVersion?: string;
  rows: Record<string, any>[];
  characters: Record<string, any>[];
  tables?: {
    videos?: Record<string, any>[];
    backgrounds?: Record<string, any>[];
    bgm?: Record<string, any>[];
    transitions?: Record<string, any>[];
  };
  mediaCatalog: BaCatalogEntry[];
  bundleCatalog: BaCatalogEntry[];
  movieSoundtracks?: ReadonlyMap<string, File>;
  soundPacks?: ReadonlyMap<
    string,
    { entry: BaCatalogEntry; member: string; clipName?: string }
  >;
  /** Opt in only for immutable character and metadata tables shared by recipes. */
  reuseTableIndexes?: boolean;
}): BaAssetPlan {
  const { group, characters, mediaCatalog, bundleCatalog } = params;
  // Plan the same actor names that will be emitted by the scene compiler.
  const scriptRows = applyBaSourceCorrections({
    GroupId: group,
    content: params.rows as (Record<string, any> & { ScriptKr: string })[],
  }).content;
  const region = params.region ?? 'jp';
  const { mediaByPath, mediaByName } = indexMedia(mediaCatalog);

  const { reuseTableIndexes = false } = params;
  const bgTable = getNumericTableIndex(
    params.tables?.backgrounds,
    'Name',
    reuseTableIndexes,
  );
  const bgmTable = getNumericTableIndex(
    params.tables?.bgm,
    'Id',
    reuseTableIndexes,
  );
  const transTable = getNumericTableIndex(
    params.tables?.transitions,
    'Name',
    reuseTableIndexes,
  );

  const rows = restoreLiveFade(group, scriptRows, transTable.get(fadeOne));
  const inputs: BaAssetPlanInput[] = [];
  const inputByUrl = new Map<string, number>();
  const addInput = (
    entry: BaCatalogEntry,
    role: BaAssetPlanInput['role'],
  ): number => {
    const existing = inputByUrl.get(entry.url);
    if (existing !== undefined) return existing;
    const id = inputs.length;
    inputs.push({
      id,
      filename: entry.name,
      ...(entry.pinnedId !== undefined ? { pinnedId: entry.pinnedId } : {}),
      path: entry.path,
      url: entry.url,
      bytes: entry.bytes,
      crc: entry.crc,
      ...(entry.md5 ? { md5: entry.md5 } : {}),
      role,
    });
    inputByUrl.set(entry.url, id);
    return id;
  };

  const outputs: BaAssetPlan['outputs'] = [];
  const missing: BaAssetPlan['missing'] = [];
  const assets: BaAssetPlan['assets'] = {
    version: 1,
    region: region === 'gl' ? 'GL' : 'JP',
    gameVersion: params.gameVersion ?? 'live',
    backgrounds: {},
    characters: {},
    music: {},
    sounds: {},
    voices: {},
    emotions: {},
    effects: {},
    videos: {},
    popups: {},
    transitions: {},
    files: [],
  };

  const prefix = `${liveBaPrefix(region, group)}/media`;
  planLiveVideos(
    rows,
    params.tables?.videos,
    region,
    prefix,
    (paths) => {
      // An explicitly selected movie track never substitutes for a BGM,
      // voice or effect, even if the catalog contains a duplicate basename.
      for (const path of paths) {
        if (!path.endsWith('.ogg')) continue;
        const key = path.split('/').at(-1)!.toLowerCase();
        const file = params.movieSoundtracks?.get(key);
        if (file)
          return {
            name: file.name,
            bytes: file.size,
            path,
            assetType: 'media',
            url: 'local://' + key,
            crc: '0',
          };
      }
      return findMediaEntry(mediaByPath, mediaByName, paths);
    },
    addInput,
    { assets, missing, outputs },
  );
  const backgroundModels = new Map<string, LiveBackgroundModel>();
  const knownGaps = baSourceGaps(group);
  const seenBg = new Set<number>();
  const seenBgm = new Set<number>();
  const seenSound = new Set<string>();
  const seenVoice = new Set<string>();
  const seenPopups = new Set<string>();
  const seenActors = new Set<string>();

  for (const row of rows) {
    // Backgrounds
    const bgId = Number(row.BGName ?? 0);
    if (bgId && !seenBg.has(bgId)) {
      seenBg.add(bgId);
      const bgRow = bgTable.get(bgId);
      const fileName = String(bgRow?.BGFileName ?? '').replace(/\\/g, '/');
      if (bgRow?.BGType === 'BlurRT') {
        (assets.blurBackgrounds ??= []).push(bgId);
      } else if (bgRow?.BGType === 'Spine') {
        const model = planSpineBackground(
          bgRow,
          bgId,
          bundleCatalog,
          prefix,
          (entry) => addInput(entry, 'background'),
          backgroundModels,
        );
        if (model) assets.backgrounds[bgId] = model;
        else missing.push({ kind: 'background', reference: fileName });
      } else if (fileName) {
        const entry = findMediaEntry(mediaByPath, mediaByName, [
          `${fileName}.jpg`,
          `${fileName}.png`,
          fileName,
        ]);
        if (entry) {
          const inputId = addInput(entry, 'background');
          const ext = entry.name.toLowerCase().endsWith('.png')
            ? '.png'
            : '.jpg';
          const outUrl = `${prefix}/bg_${bgId}${ext}`;
          outputs.push({
            kind: 'copy',
            url: outUrl,
            input: inputId,
            mime: ext === '.png' ? 'image/png' : 'image/jpeg',
          });
          assets.backgrounds[String(bgId)] = {
            renderer: 'image',
            name: entry.name,
            url: outUrl,
          };
        } else {
          missing.push({ kind: 'background', reference: fileName });
        }
      } else {
        // Only skip proven source gaps and fileless render-target cues.
        // Keep actual missing background assets fatal.
        for (const [index, source] of rows.entries()) {
          if (source.BGName !== bgId) continue;
          const gap = knownGaps.find(
            (g) => g.field === 'BGName' && g.row === index && g.value === bgId,
          );
          if (
            !gap &&
            !(
              !bgRow &&
              ((group === 2004403 && index === 54 && bgId === 1007327460) ||
                (group === 1004305 && index === 158 && bgId === 3398713047))
            )
          ) {
            missing.push({ kind: 'background', reference: String(bgId) });
            break;
          }
          (assets.sourceGaps ??= []).push(
            gap ?? {
              group,
              row: index,
              field: 'BGName',
              value: bgId,
              reason:
                'The authored background ID is absent from the background table. Keep the preceding background.',
            },
          );
        }
      }
    }

    // BGM
    const bgmId = Number(row.BGMId ?? 0);
    if (bgmId && bgmId !== 999 && !seenBgm.has(bgmId)) {
      seenBgm.add(bgmId);
      const bgmRow = bgmTable.get(bgmId);
      const bgmPath = String(bgmRow?.Path ?? '').replace(/\\/g, '/');
      if (bgmPath) {
        const entry = findMediaEntry(mediaByPath, mediaByName, [
          `${bgmPath}.ogg`,
          bgmPath,
        ]);
        // Decagrammaton uses separate intro and verse files. Do not
        // substitute the full track or keep playing the previous cue.
        const segment =
          routes.chapters[0].includes(group) &&
          ((bgmId === 1201 && bgmPath === 'Audio/BGM/Theme_48_Intro') ||
            (bgmId === 1202 && bgmPath === 'Audio/BGM/Theme_48_Verse'));
        const gaps = (reason: string): BaSourceGap[] =>
          rows.flatMap((source, row) =>
            source.BGMId === bgmId
              ? [{ group, row, field: 'BGMId', value: bgmId, reason }]
              : [],
          );
        const fallback = segment
          ? gaps(
              'A music segment is unavailable. This section will play without music.',
            )
          : undefined;
        if (entry) {
          const inputId = addInput(entry, 'bgm');
          if (fallback) inputs[inputId].musicFallback = fallback;
          const outUrl = `${prefix}/bgm_${bgmId}.ogg`;
          outputs.push({
            kind: 'copy',
            url: outUrl,
            input: inputId,
            mime: 'audio/ogg',
          });
          assets.music[String(bgmId)] = {
            url: outUrl,
            gain: 1,
            loopStart: Number(bgmRow?.LoopStartTime ?? 0),
            loopEnd: Number(bgmRow?.LoopEndTime ?? 0),
          };
        } else if (fallback) {
          (assets.sourceGaps ??= []).push(...fallback);
        } else if (
          region === 'gl' &&
          bgmId === 1 &&
          bgmPath === 'Audio/BGM/Theme_01' &&
          [32200, 33160, 33190].includes(group)
        ) {
          // The Global database names Theme_01, but its release manifest
          // omits this track. A supplied original still takes precedence.
          (assets.sourceGaps ??= []).push(
            ...gaps(
              'Theme_01 is missing from the Global catalog. This section will play without music.',
            ),
          );
        } else {
          missing.push({ kind: 'bgm', reference: bgmPath });
        }
      } else {
        missing.push({ kind: 'bgm', reference: String(bgmId) });
      }
    }

    // Sound effects
    const soundName = typeof row.Sound === 'string' ? row.Sound.trim() : '';
    const cues = [soundName];
    if (row.BGEffect === 3134544579) cues.push('UI_FX_BG_UnderFire');
    for (const raw of String(row.ScriptKr ?? '').split('\n')) {
      const [slot, action, token] = canonicalBaScriptLine(raw).split(';');
      if (
        /^#[1-5]$/.test(slot) &&
        action === 'em' &&
        Object.hasOwn(liveEmotionSounds, token)
      )
        cues.push(liveEmotionSounds[token]);
    }
    for (const soundName of cues) {
      if (!soundName || seenSound.has(soundName)) continue;
      seenSound.add(soundName);
      const entry = findMediaEntry(mediaByPath, mediaByName, [
        `Audio/SFX/${soundName}.ogg`,
        `Audio/SFX/${soundName}.wav`,
        `${soundName}.ogg`,
      ]);
      const pack =
        params.soundPacks?.get(soundName) ??
        params.soundPacks?.get(soundName.toLowerCase());
      if (entry) {
        const inputId = addInput(entry, 'sound');
        const outUrl = `${prefix}/sfx_${encodeURIComponent(soundName)}.ogg`;
        outputs.push({
          kind: 'copy',
          url: outUrl,
          input: inputId,
          mime: 'audio/ogg',
        });
        assets.sounds[soundName] = outUrl;
      } else if (pack) {
        const url = `${prefix}/sfx_${soundName}.wav`;
        outputs.push({
          kind: 'vorbis',
          input: addInput(pack.entry, 'sound'),
          member: pack.member,
          name: pack.clipName ?? soundName,
          url,
        });
        assets.sounds[soundName] = url;
      } else {
        missing.push({ kind: 'sound', reference: soundName });
      }
    }

    const popup = row.PopupFileName;
    if (typeof popup === 'string' && popup && !seenPopups.has(popup)) {
      seenPopups.add(popup);
      const entry = findMediaEntry(mediaByPath, mediaByName, [
        'UIs/03_Scenario/04_ScenarioImage/' + popup + '.png',
      ]);
      if (entry) {
        const url = prefix + '/popups/' + encodeURIComponent(popup) + '.png';
        outputs.push({
          kind: 'copy',
          url,
          input: addInput(entry, 'popup'),
          mime: 'image/png',
        });
        assets.popups[popup] = url;
      }
    }

    // Voices
    const voiceName = typeof row.VoiceJp === 'string' ? row.VoiceJp.trim() : '';
    if (voiceName && !seenVoice.has(voiceName)) {
      seenVoice.add(voiceName);
      const entry = findMediaEntry(mediaByPath, mediaByName, [
        `Audio/VOC_JP/${voiceName}.ogg`,
        `${voiceName}.ogg`,
      ]);
      if (entry) {
        const inputId = addInput(entry, 'voice');
        const outUrl = `${prefix}/voice_${encodeURIComponent(voiceName)}.ogg`;
        outputs.push({
          kind: 'copy',
          url: outUrl,
          input: inputId,
          mime: 'audio/ogg',
        });
        assets.voices[voiceName] = outUrl;
      } else {
        missing.push({ kind: 'voice', reference: voiceName });
      }
    }

    // Transitions
    const transId = Number(row.Transition ?? 0);
    if (transId && !assets.transitions[String(transId)]) {
      const transRow = transTable.get(transId);
      if (transRow) {
        assets.transitions[String(transId)] = {
          TransitionOut: String(transRow.TransitionOut ?? ''),
          TransitionIn: String(transRow.TransitionIn ?? ''),
          TransitionOutResource: String(transRow.TransitionOutResource ?? ''),
          TransitionInResource: String(transRow.TransitionInResource ?? ''),
          TransitionOutDuration: Number(transRow.TransitionOutDuration ?? 0),
          TransitionInDuration: Number(transRow.TransitionInDuration ?? 0),
        };
      }
    }

    // Character actors in ScriptKr
    const script = String(row.ScriptKr ?? '');
    for (const line of script.split('\n')) {
      const trimmed = line.trim();
      if (/^[1-5];/.test(trimmed)) {
        const actor = trimmed.split(';')[1];
        if (actor) seenActors.add(actor);
      }
    }
  }

  planLiveEffects(
    rows,
    bundleCatalog,
    mediaCatalog.some((entry) => entry.url.startsWith('https://')),
    prefix,
    (entry) => addInput(entry, 'effect'),
    outputs,
    assets.effects,
  );
  planLiveEmotions(
    rows,
    bundleCatalog,
    prefix,
    (entry) => addInput(entry, 'emotion'),
    outputs,
    assets.emotions,
  );
  const charactersPlan = planCharacters(
    seenActors,
    characters,
    bundleCatalog,
    prefix,
    (entry) => addInput(entry, 'character-bundle'),
    missing,
    reuseTableIndexes,
  );
  assets.characters = charactersPlan.assets;
  return {
    inputs,
    outputs,
    assets,
    missing,
    models: [...charactersPlan.models, ...backgroundModels.values()],
  };
}

export interface DynamicBaImportOptions {
  movieSoundtracks?: File[];
  cutsceneRenders?: File[];
  fetchImpl?: typeof fetch;
  desktopFetch?: (
    url: string,
    options?: { maxBytes?: number },
  ) => Promise<DesktopAllowlistedFetchResult>;
  prepareCatalogAsset?: (
    spec: DesktopCatalogAssetSpec,
  ) => Promise<DesktopPreparedOriginal>;
}

/**
 * Download (Desktop) or extract (Web local files) a dynamically discovered BA
 * chapter using the persistent BaWorkerPool in tolerant mode.
 */
export async function importDynamicBaChapter(
  episode: Episode,
  localFiles: File[] | undefined,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
  options: DynamicBaImportOptions = {},
): Promise<string[]> {
  const batch = joinBaCatalogBatch();
  return withBaPipelineSlot(signal, () =>
    installDynamicBaChapter(
      episode,
      localFiles,
      signal,
      report,
      options,
      batch,
    ),
  );
}

async function installDynamicBaChapter(
  episode: Episode,
  localFiles: File[] | undefined,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
  options: DynamicBaImportOptions,
  batch: BaCatalogBatch,
): Promise<string[]> {
  let recipe = getDynamicRecipe(episode.id);
  if (
    (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local') &&
    !recipe.cachedSource
  ) {
    await hydrateUserCatalog();
    recipe = getDynamicRecipe(episode.id);
  }
  if (!recipe || (recipe.kind !== 'ba-live' && recipe.kind !== 'ba-local')) {
    throw new Error('Missing dynamic recipe for this Blue Archive chapter.');
  }
  signal.throwIfAborted();
  report({
    bytes: 0,
    total: 0,
    filesDone: 0,
    filesTotal: 1,
    fraction: 0.05,
    message: 'Planning Blue Archive chapter assets',
  });

  if (!recipe.cachedSource || !recipe.cachedCharacters) {
    throw new Error(
      'Dynamic chapter source rows are unavailable. Re-sync or re-import ExcelDB.db.',
    );
  }

  // Resolve media + bundle catalogs when online on Desktop, or match local files
  let mediaCatalog: BaCatalogEntry[] = [];
  let bundleCatalog: BaCatalogEntry[] = [];
  const desktopPrepare =
    options.prepareCatalogAsset ??
    (typeof window !== 'undefined'
      ? window.onlystoryDesktop?.prepareCatalogAsset
      : undefined);

  const localByUrl = new Map<string, File>();
  if (localFiles?.length) {
    for (const file of localFiles) {
      const rel = (
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name
      ).replace(/\\/g, '/');
      signal.throwIfAborted();
      localByUrl.set('local://' + rel, file);
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.bundle') || lower.endsWith('.zip')) {
        bundleCatalog.push({
          path: `Bundle/${rel}`,
          name: file.name,
          url: `local://${rel}`,
          bytes: file.size,
          crc: '0',
          assetType: 'bundle',
          ...(lower.endsWith('.zip')
            ? { memberPaths: await bundleMembers(file) }
            : {}),
        });
      } else if (/\.(jpg|jpeg|png|ogg|mp3|wav|mp4)$/i.test(lower)) {
        mediaCatalog.push({
          path: `Media/${rel}`,
          name: file.name,
          url: `local://${rel}`,
          bytes: file.size,
          crc: '0',
          assetType: 'media',
        });
      }
    }
  } else if (
    recipe.resourceBaseUrl &&
    (recipe.mediaCatalogUrl || recipe.bundleCatalogUrl) &&
    (desktopPrepare || options.fetchImpl)
  ) {
    if (
      recipe.region === 'gl' &&
      recipe.resourceBaseUrl === globalSnapshotRoot &&
      recipe.mediaCatalogUrl ===
        globalSnapshotRoot + '/MediaResources/Catalog/MediaCatalog.json'
    ) {
      [mediaCatalog, bundleCatalog] = await batch.readGlobal(
        globalManifestUrl,
        recipe,
        options,
        signal,
        (reading) =>
          loadGlobalCatalog(() =>
            fetchAllowlistedJson(
              globalManifestUrl,
              options.fetchImpl,
              options.desktopFetch,
              reading,
            ),
          ),
      );
    } else {
      const catalogs = { ...options, sharing: { batch, recipe } };
      // Release this chapter's other subscription if either catalog fails.
      const stop = new AbortController();
      const reading = AbortSignal.any([signal, stop.signal]);
      try {
        [mediaCatalog, bundleCatalog] = await Promise.all([
          recipe.mediaCatalogUrl
            ? fetchAssetCatalog(
                'media',
                recipe.mediaCatalogUrl,
                recipe.resourceBaseUrl,
                reading,
                catalogs,
              )
            : [],
          recipe.bundleCatalogUrl
            ? fetchBaBundleCatalog(
                recipe.resourceBaseUrl,
                recipe.bundleCatalogUrl,
                reading,
                catalogs,
              )
            : [],
        ]);
      } finally {
        stop.abort();
      }
    }
    signal.throwIfAborted();
  }

  const movieSoundtracks = new Map<string, File>();
  for (const file of options.movieSoundtracks ?? []) {
    if (!/\.ogg$/i.test(file.name)) continue;
    const key = file.name.toLowerCase();
    if (movieSoundtracks.has(key))
      throw Error('Select only one movie soundtrack named ' + file.name);
    movieSoundtracks.set(key, file);
  }
  const plan = planBaChapterAssets({
    movieSoundtracks,
    group: recipe.group,
    region: recipe.region,
    gameVersion: recipe.gameVersion,
    rows: recipe.cachedSource.content,
    characters: recipe.cachedCharacters.DataList,
    tables: recipe.cachedTables,
    reuseTableIndexes: true,
    soundPacks: bundleCatalog.length
      ? (await import('./ba/live-sounds')).liveSoundPacks(bundleCatalog)
      : undefined,
    mediaCatalog,
    bundleCatalog,
  });

  const supplements = new Map<number, File>();
  if (options.movieSoundtracks?.length) {
    for (const input of plan.inputs) {
      if (input.role !== 'video-sound') continue;
      const file = movieSoundtracks.get(input.filename.toLowerCase());
      if (!file) continue;
      signal.throwIfAborted();
      if (
        !file.size ||
        file.size > 64 * 1024 * 1024 ||
        (await file.slice(0, 4).text()) !== 'OggS'
      )
        throw Error('Invalid Ogg soundtrack: ' + file.name);
      // Keep receipts distinct for two same-size local edits of one movie.
      input.sha256 = await sha256(new Uint8Array(await file.arrayBuffer()));
      supplements.set(input.id, file);
    }
    const expected = plan.missing
      .filter((m) => m.kind === 'movie-soundtrack')
      .map((m) => m.reference);
    if (!supplements.size || expected.length) {
      throw Error(
        expected.length
          ? 'Choose the original soundtrack: ' + expected.join(', ')
          : 'This story has no matching movie soundtrack.',
      );
    }
  }
  const captions = recipe.cachedTables?.cutsceneCaptions;
  if (
    captions?.length &&
    recipe.cachedSource.content.some(
      (row) => baTimeline(String(row.ScriptKr ?? '')) === captionTimeline,
    )
  )
    plan.assets.cutsceneCaptions = { [captionTimeline]: captions };
  const local = !!localFiles?.length;
  const renders = await addCutsceneRenders(
    plan,
    episode.id,
    recipe.cachedSource.content,
    local ? localFiles : (options.cutsceneRenders ?? []),
    local,
    signal,
  );
  for (const [id, file] of renders) supplements.set(id, file);
  if (!local) {
    const missing = plan.missing.find(
      (m) =>
        m.kind === 'background' ||
        m.kind === 'bgm' ||
        (m.kind === 'character-bundle' &&
          !!recipe.bundleCatalogUrl &&
          !bundleCatalog.length),
    );
    if (missing)
      throw Error(`Missing Blue Archive ${missing.kind}: ${missing.reference}`);
  }
  const downloadDiagnostics: CompilerDiagnostic[] = plan.missing.map((m) => ({
    code: `missing-${m.kind}`,
    detail:
      m.kind === 'movie-soundtrack'
        ? `Video has no soundtrack. Include ${m.reference} in the imported folder.`
        : `Unresolved ${m.kind}: ${m.reference}`,
  }));
  const workerRecipe = {
    version: 2,
    group: recipe.group,
    tolerant: true,
    requireComplete: !local,
    episode,
    inputs: plan.inputs,
    outputs: plan.outputs,
    models: plan.models,
    assets: plan.assets,
    inlineSource: {
      source: recipe.cachedSource,
      names: recipe.cachedCharacters,
      english:
        recipe.region === 'jp' && recipe.englishVerified
          ? (await import('./ba/live-english')).japanEnglishSource(recipe)
          : undefined,
    },
  };
  const { installBaRecipe } = await import('./ba');
  const result = await installBaRecipe(workerRecipe, signal, report, {
    local: local
      ? (input) => renders.get(input.id) ?? localByUrl.get(input.url)
      : undefined,
    prepare: desktopPrepare,
    supplements,
  });
  await updateEpisodeDiagnostics(episode.id, [
    ...downloadDiagnostics,
    ...(result.diagnostics ?? []),
  ]);
  return result.installationFiles;
}

export interface LocalBaFolderResult {
  discoveredEpisodes: number;
  discoveredEvents: number;
  importedEpisodes: string[];
  episodes: Episode[];
}

/**
 * Web/PWA (and Desktop) local-folder discovery & optional import for user-supplied
 * BA original packs (ExcelDB.db + optional media/bundle files) without hitting
 * CORS-blocked official CDNs.
 */
export async function discoverAndImportBaLocalFolder(
  files: File[],
  options: {
    region?: BaRegion;
    importImmediately?: boolean;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  } = {},
): Promise<LocalBaFolderResult> {
  const region = options.region ?? 'jp';
  const dbFile = files.find((file) => file.name.toLowerCase() === 'exceldb.db');
  if (!dbFile) {
    throw new Error(
      'No ExcelDB.db file found in the selected folder or files.',
    );
  }
  const dbBytes = new Uint8Array(await dbFile.arrayBuffer());
  const existingIds = new Set<string>([
    ...builtInEpisodeIds,
    ...getUserCatalogSnapshot().episodes.map((ep) => ep.id),
  ]);

  const discovered = await discoverBaStoriesFromDatabase(dbBytes, {
    region,
    existingIds,
    sourceKind: 'ba-local',
    onProgress: options.onProgress,
  });

  if (discovered.episodes.length) {
    const { upgrades } = await addJapanTranslations(discovered);
    options.signal?.throwIfAborted();
    await upsertUserCatalog({
      episodes: [...discovered.episodes, ...upgrades],
      recipes: discovered.recipes,
      builtInIds: builtInEpisodeIds,
    });
  }

  const importedEpisodes: string[] = [];
  if (options.importImmediately && discovered.episodes.length) {
    const signal = options.signal ?? new AbortController().signal;
    for (const episode of discovered.episodes) {
      signal.throwIfAborted();
      options.onProgress?.(`Importing ${episode.title}…`);
      await importDynamicBaChapter(episode, files, signal, () => {});
      importedEpisodes.push(episode.id);
    }
  }

  const totalBa = getUserCatalogSnapshot().episodes.filter(
    (ep) => ep.game === 'ba',
  ).length;
  await setGameSyncState('ba', {
    lastSyncedAt: new Date().toISOString(),
    version: `local-${getActiveBaSchema(region).schema.gameVersion}`,
    discoveredCount: totalBa,
    schemaVersion: getActiveBaSchema(region).schema.gameVersion,
  });

  return {
    discoveredEpisodes: discovered.episodes.length,
    discoveredEvents: discovered.newEventCount,
    importedEpisodes,
    episodes: discovered.episodes,
  };
}
