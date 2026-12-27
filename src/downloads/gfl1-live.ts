import { unzipSync } from 'fflate';
import { load, type Asset, type Texture2DData } from 'unity-asset-reader';
import { convertBrowserAudio } from './ba/convert';
import { getBaWorkerPool } from './ba/worker-pool';
import type { Episode } from '../model';
import { compileScript } from '../../scripts/gfl1-story.mjs';
import gfl1ReleaseDates from '../../scripts/gfl1-release-dates.json';
import gfl1EventTypes from '../../scripts/gfl1-event-types.json';
import { builtInEpisodeIds } from '../content';
import {
  extractAcbStreams,
  findAcbStream,
  type AcbCueStream,
} from './gfl1/cri-acb';
import {
  getDynamicRecipe,
  getUserCatalogSnapshot,
  setGameSyncState,
  upsertUserCatalog,
  type Gfl1LiveRecipe,
} from './user-catalog';
import type {
  DesktopAllowlistedFetchResult,
  DesktopCatalogAssetSpec,
} from './providers';
import type { DownloadProgress } from './pjsk';

export const GFL1_DATA_BASE =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-us/main/';
export const GFL1_CN_DATA_BASE =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-ch/main/';
export const GFL1_CDN_BASE = 'https://gfus-cdn.sunborngame.com/android/';

const STABLE_EVENT_SLUGS = new Map<string, string>([
  ['-1', 'operation-cube'],
  ['-10,-11,-12,-13', 'deep-dive'],
  ['-24,-25,-26,-27,-28', 'continuum-turbulence'],
  ['-41', 'dual-randomness'],
  ['-48', 'poincare-recurrence'],
]);

const RELEASE_DATES =
  (
    gfl1ReleaseDates as {
      collections?: Record<string, { date?: string }>;
    }
  ).collections ?? {};

const EVENT_TYPES = gfl1EventTypes as Record<
  string,
  'story' | 'collaboration' | 'special'
>;

export interface RawGfl1PlaybackRow {
  id: number;
  story_campaign_id: string;
  name: string;
  chapter?: string;
  type: number;
  description?: string;
  is_hide?: number;
  tag?: string;
  order: number;
  campaign_sub_name?: string;
}

export interface RawGfl1StoryRow {
  id: number;
  mission_id?: string;
  description?: string;
  scripts?: string;
  campaign: number;
  bgm?: string;
  title?: string;
  is_util?: number;
  start?: string;
  round?: string;
  point?: string;
  first?: string;
  mid?: string;
  end?: string;
  fail?: string;
  step_start_story?: string;
  step_end_story?: string;
  story_playback_sub_id?: number;
  background_code?: string;
}

export interface Gfl1LiveDiffInput {
  playbackRows: RawGfl1PlaybackRow[];
  storyRows: RawGfl1StoryRow[];
  labels: Record<string, string>;
  existingIds: ReadonlySet<string>;
  version?: string;
  discoveredAt?: string;
}

export interface Gfl1LiveDiffResult {
  episodes: Episode[];
  recipes: Record<string, Gfl1LiveRecipe>;
  version: string;
  newEventCount: number;
}

export function parseGfl1LabelTable(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  const clean = text.replace(/^\ufeff/, '');
  for (const line of clean.split(/\r?\n/)) {
    const idx = line.indexOf(',');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line
      .slice(idx + 1)
      .trim()
      .replaceAll('//c', ',')
      .replaceAll('//n', ' ');
    if (key) result[key] = value;
  }
  return result;
}

function slugifyTitle(title: string, fallback: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const slug = ascii.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function fixCollectionTitle(key: string, raw: string): string {
  if (
    key === 'story_playback-10000026' &&
    raw === 'Poincar\u00c3\u00a9 Recurrence'
  ) {
    return 'Poincaré Recurrence';
  }
  return raw;
}

function parseScriptRefs(
  value: string | undefined,
  keyed = false,
): { script: string; rawPath: string; trigger: string }[] {
  if (!value) return [];
  const out: { script: string; rawPath: string; trigger: string }[] = [];
  for (const rawItem of value.split(',')) {
    const item = rawItem.trim();
    if (!item) continue;
    let trigger = '';
    let scriptPart = item;
    if (keyed && item.includes(':')) {
      const idx = item.indexOf(':');
      trigger = item.slice(0, idx).trim();
      scriptPart = item.slice(idx + 1).trim();
    }
    const rawPath = scriptPart.replace(/\.txt$/i, '').replaceAll('\\', '/');
    const script = rawPath.toLowerCase().startsWith('battleavg/')
      ? rawPath.slice('battleavg/'.length)
      : rawPath;
    if (script) out.push({ script, rawPath, trigger });
  }
  return out;
}

/**
 * Pure diff building GFL1 episodes and recipes from native replay + story tables.
 */
export function diffGfl1Catalog(input: Gfl1LiveDiffInput): Gfl1LiveDiffResult {
  const discoveredAt = input.discoveredAt ?? new Date().toISOString();
  const version = input.version || `gfl1-us-${input.playbackRows.length}`;
  const labels = input.labels;

  const sortedPlayback = [...input.playbackRows].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id - b.id,
  );
  const storiesByCampaign = new Map<number, RawGfl1StoryRow[]>();
  for (const row of input.storyRows) {
    const list = storiesByCampaign.get(row.campaign) ?? [];
    list.push(row);
    storiesByCampaign.set(row.campaign, list);
  }
  for (const list of storiesByCampaign.values()) {
    list.sort((a, b) => a.id - b.id);
  }

  const usedSlugs = new Set<string>();
  const episodes: Episode[] = [];
  const recipes: Record<string, Gfl1LiveRecipe> = {};
  const newCollections = new Set<string>();
  const globalAssignedScripts = new Set<string>();

  for (const replay of sortedPlayback) {
    const campaigns = String(replay.story_campaign_id ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n));
    if (!campaigns.length) continue;

    const isMainStory =
      replay.type === 1 && campaigns.length === 1 && campaigns[0] >= 0;
    const isEvent = campaigns.every((c) => c < 0);
    if (!isMainStory && !isEvent) continue;

    const rawTitle = fixCollectionTitle(
      replay.name,
      labels[replay.name] || replay.name,
    );

    let slug: string;
    if (isMainStory) {
      slug =
        campaigns[0] === 1 ? 'chapter-1-normal' : `chapter-${campaigns[0]}`;
    } else {
      const stable = STABLE_EVENT_SLUGS.get(campaigns.join(','));
      slug = stable || slugifyTitle(rawTitle, `native-event-${replay.id}`);
      if (usedSlugs.has(slug)) slug = `${slug}-${replay.id}`;
    }
    usedSlugs.add(slug);

    const collectionId = `gfl1-${slug}`;
    const collectionTitle = isMainStory
      ? rawTitle.startsWith('Chapter')
        ? rawTitle
        : `Chapter ${campaigns[0]} · ${rawTitle}`
      : rawTitle;
    const sectionLabels = (labels[replay.campaign_sub_name ?? ''] || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const releaseDate = RELEASE_DATES[collectionId]?.date || '2020-01-01';
    const eventType = isMainStory
      ? undefined
      : (EVENT_TYPES[collectionId] ?? 'story');

    const campaignRows = campaigns.flatMap(
      (c) => storiesByCampaign.get(c) ?? [],
    );
    campaignRows.sort((a, b) => a.id - b.id);

    let orderInCollection = 0;
    for (const row of campaignRows) {
      const subId = row.story_playback_sub_id ?? 0;
      const sectionOrder = subId === 0 ? 998 : subId;
      const sectionTitle =
        subId === 0
          ? 'Additional scenes'
          : sectionLabels[subId - 1] || `Section ${subId}`;
      const missionTitle =
        (row.title && labels[row.title]) ||
        (row.description && labels[row.description]) ||
        `Mission ${row.mission_id || row.id}`;

      const refs: {
        script: string;
        rawPath: string;
        phase: string;
      }[] = [];
      const fields: [keyof RawGfl1StoryRow, string, boolean][] = [
        ['start', 'opening', false],
        ['scripts', 'replay', false],
        ['first', 'first-clear', false],
        ['mid', 'mid', false],
        ['end', 'ending', false],
        ['round', 'round', true],
        ['point', 'map', true],
        ['step_start_story', 'step-start', true],
        ['step_end_story', 'step-end', true],
        ['fail', 'failure', false],
      ];

      for (const [field, phase, keyed] of fields) {
        const parsed = parseScriptRefs(row[field] as string | undefined, keyed);
        for (const item of parsed) {
          if (
            !refs.some(
              (r) => r.script.toLowerCase() === item.script.toLowerCase(),
            )
          ) {
            refs.push({
              script: item.script,
              rawPath: item.rawPath,
              phase,
            });
          }
        }
      }

      for (const ref of refs) {
        const lower = ref.script.toLowerCase();
        if (globalAssignedScripts.has(lower)) continue;
        globalAssignedScripts.add(lower);
        orderInCollection++;

        const episodeId = `gfl1-${ref.script}`;
        if (input.existingIds.has(episodeId)) continue;

        const safeScriptFile = encodeURIComponent(ref.script);
        const contentUrl = `/private/gfl1/stories/${safeScriptFile}.json`;
        const episodeTitle = /^1-\d+-[12]$/.test(ref.script)
          ? `${ref.script.split('-').slice(0, 2).join('-')} · ${ref.script.endsWith('-1') ? 'Opening' : 'Ending'}`
          : `${missionTitle} · ${ref.phase.replaceAll('-', ' ')}`;

        episodes.push({
          id: episodeId,
          game: 'gfl1',
          story: collectionTitle,
          title: episodeTitle,
          description: `${collectionTitle} · ${sectionTitle}`,
          category: isMainStory ? 'Main story' : 'Event',
          ...(eventType ? { eventType } : {}),
          order: orderInCollection,
          date: releaseDate,
          minutes: 5,
          availability: 'available',
          capabilities: [
            'Original English text',
            'Original backgrounds',
            'Character portraits',
            'BGM & sound effects',
          ],
          origin: 'game',
          collectionId,
          chapter: {
            id: `${slug}-${sectionOrder}`,
            title: sectionTitle,
            order: sectionOrder,
          },
          textLocales: ['en'],
          entryNodeId: `${ref.script}:1`,
          acquisition: 'gfl1-live-v1',
          userDiscovered: true,
          dynamicSource: {
            kind: 'gfl1-live',
            discoveredAt,
            version,
          },
          content: {
            url: contentUrl,
            count: 1,
            format: 'gfl1-story-v1',
          },
          renderer: { id: 'gfl1', payload: null },
          nodes: [],
          assets: [contentUrl],
        });

        recipes[episodeId] = {
          kind: 'gfl1-live',
          episodeId,
          script: ref.script,
          rawPath: ref.rawPath,
          contentUrl,
        };
        newCollections.add(collectionId);
      }
    }
  }

  return {
    episodes,
    recipes,
    version,
    newEventCount: newCollections.size,
  };
}

// ---------- Text & Media Request Parsing ----------

export function extractGfl1ExpressionRequests(
  text: string,
): Map<string, Set<number>> {
  const expressions = new Map<string, Set<number>>();
  for (const line of text.split(/\r?\n/)) {
    const header = line.includes('||') ? line.split('||', 1)[0] : '';
    const actors = header.split(/[;；]/);
    for (const match of line.matchAll(/<Pic>(.*?)<\/Pic>/g)) {
      actors.push(...match[1].split(/[[\]&,]/));
    }
    for (const actor of actors) {
      const m = /(?:^|>)([^()<>|；]+)\((\d+)\)/.exec(actor.trim());
      if (m) {
        const name = m[1].trim().replace(/#隐身$/, '');
        if (!name) continue;
        const set = expressions.get(name) ?? new Set<number>();
        set.add(Number(m[2]));
        expressions.set(name, set);
      }
    }
  }
  return expressions;
}

export function extractGfl1BackgroundIds(text: string): number[] {
  const ids = new Set<number>();
  for (const m of text.matchAll(/<BIN>(\d+)<\/BIN>/g)) {
    ids.add(Number(m[1]));
  }
  for (const panel of text.matchAll(/<ShootPanel>([\s\S]*?)<\/ShootPanel>/g)) {
    for (const m of panel[1].matchAll(/%%bgnum=(\d+)/g)) {
      ids.add(Number(m[1]));
    }
  }
  for (const cg of text.matchAll(/<CG>(.*?)<\/CG>/g)) {
    for (const part of cg[1].split(',')) {
      const trimmed = part.trim();
      if (/^\d+$/.test(trimmed)) ids.add(Number(trimmed));
    }
  }
  return [...ids].sort((a, b) => a - b);
}

export function extractGfl1AudioCues(text: string): {
  bgm: string[];
  sfx: string[];
} {
  const stops = new Set(['', 'Empty', 'SE_Empty', 'BGM_Empty', 'BGM_PAUSE']);
  const bgm = new Set<string>();
  const sfx = new Set<string>();
  for (const m of text.matchAll(/<BGM>(.*?)<\/BGM>/g)) {
    const cue = m[1].trim();
    if (!stops.has(cue)) bgm.add(cue);
  }
  for (const m of text.matchAll(/<SE(?:[12])?>([^<>]*)<\/SE(?:[12])?>/g)) {
    const cue = m[1].trim();
    if (!stops.has(cue) && !cue.startsWith('Stop_')) sfx.add(cue);
  }
  for (const panel of text.matchAll(/<ShootPanel>([\s\S]*?)<\/ShootPanel>/g)) {
    for (const field of panel[1].matchAll(/%%audio=([^%<]*)/g)) {
      for (const item of field[1].split(',')) {
        const m = /^(.+)-\d+(?:\.\d+)?$/.exec(item.trim());
        if (m && !stops.has(m[1].trim())) sfx.add(m[1].trim());
      }
    }
  }
  return { bgm: [...bgm].sort(), sfx: [...sfx].sort() };
}

export function parseGfl1AudioTemplate(text: string): {
  bgm: Map<string, { stream: string; bank: string }>;
  sfx: Map<string, { stream: string; bank: string }>;
} {
  const bgm = new Map<string, { stream: string; bank: string }>();
  const sfx = new Map<string, { stream: string; bank: string }>();
  const clean = text.replace(/^\ufeff/, '');
  for (const line of clean.split(/\r?\n/)) {
    const stripped = line.split('//', 1)[0].trim();
    if (!stripped) continue;
    const fields = stripped.split('|');
    if (fields.length < 4 || !fields[1] || !fields[2]) continue;
    const category = fields[0];
    const entry = { stream: fields[2], bank: fields[3] };
    if (category === 'AudioBGM') bgm.set(fields[1], entry);
    else if (category === 'AudioBT' || category === 'AudioUI')
      sfx.set(fields[1], entry);
  }
  return { bgm, sfx };
}

// ---------- Fetching & Session Caches ----------

type FetchFn = typeof fetch;
type DesktopFetchFn = (
  url: string,
  options?: { maxBytes?: number },
) => Promise<DesktopAllowlistedFetchResult>;
type ReadCatalogAssetFn = (
  spec: DesktopCatalogAssetSpec,
) => Promise<Uint8Array<ArrayBuffer>>;
type ConvertAudioFn = (
  format: 'hca' | 'adx',
  bytes: Uint8Array<ArrayBuffer>,
) => Promise<Uint8Array<ArrayBuffer>>;

type ByteProgress = (received: number, expected: number) => void;
class Gfl1TimeoutError extends Error {
  constructor() {
    super(
      'GFL1 download timed out after 30 seconds without data. Please retry.',
    );
  }
}

async function fetchBytes(
  url: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
  maxBytes?: number,
  progress?: ByteProgress,
): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  if (desktopFetch) {
    const res = await desktopFetch(url, maxBytes ? { maxBytes } : undefined);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    progress?.(res.bytes.byteLength, res.bytes.byteLength);
    return res.bytes;
  }
  // Some background bundles exceed 130 MB. Limit inactivity, not total time.
  const idle = new AbortController();
  const requestSignal = signal
    ? AbortSignal.any([signal, idle.signal])
    : idle.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function resetTimeout() {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new Gfl1TimeoutError()), 30_000);
  }
  resetTimeout();
  try {
    const response = await fetchImpl(url, { signal: requestSignal });
    if (!response.ok)
      throw new Error(`HTTP ${response.status} fetching ${url}`);
    if (!response.body) return new Uint8Array(await response.arrayBuffer());
    const expected = Number(response.headers.get('content-length') || 0);
    let received = 0;
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          resetTimeout();
          received += chunk.byteLength;
          progress?.(received, expected);
          controller.enqueue(chunk);
        },
      }),
      { signal: requestSignal },
    );
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    requestSignal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(
  url: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
): Promise<string> {
  const bytes = await fetchBytes(url, signal, fetchImpl, desktopFetch);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface ResdataFile {
  resname: string;
  sizeCompress: number;
  // fileHash covers the unpacked file. fileHashs covers the CDN payload(s).
  fileHashs?: string[];
}

interface ResdataBundleEntry extends ResdataFile {
  assetBundleName: string;
}

interface RawResdataBundleEntry extends ResdataBundleEntry {
  assetAllRes?: { resName?: string }[];
}

interface ResdataBytesEntry extends ResdataFile {
  fileName: string;
}

interface Gfl1ResourceIndex {
  version: string;
  cdnBase: string;
  assetTextes?: ResdataBundleEntry;
  backgroundToBundle: Map<string, ResdataBundleEntry>;
  prefabToBundle: Map<string, ResdataBundleEntry>;
  acbByLowerName: Map<string, ResdataBytesEntry>;
}

const GFL1_MAX_CONCURRENT_CHAPTERS = 3;

const cachedResourceIndices = new Map<string, Promise<Gfl1ResourceIndex>>();
let cachedProfiles: Promise<string[]> | null = null;
let cachedAudioTemplate: Promise<{
  bgm: Map<string, { stream: string; bank: string }>;
  sfx: Map<string, { stream: string; bank: string }>;
}> | null = null;

const indexProgressListeners = new Set<
  (received: number, total: number) => void
>();
type PortraitList = ({ name: string; url: string } | null)[];
type ResolvedPortraits = [name: string, expressions: PortraitList][];
const MAX_CACHED_BUNDLES = 7;
const DESKTOP_PORTRAIT_TRIM_BYTES = 96 * 1024 * 1024;
const MAX_PORTRAIT_REQUESTS = 128;
const MAX_PORTRAIT_SLOTS_PER_REQUEST = 1024;

function newImageSession() {
  return {
    textureUrls: new Map<string, string>(),
    portraits: new Map<string, ResolvedPortraits>(),
  };
}
let imageSession = newImageSession();
const sessionBundleCache = new Map<
  string,
  { bytes: Uint8Array<ArrayBuffer>; desktopPortrait: boolean }
>();
let portraitIdleTimer: ReturnType<typeof setTimeout> | undefined;

interface BundleLoad {
  promise: Promise<Uint8Array<ArrayBuffer>>;
  listeners: Set<ByteProgress>;
  controller: AbortController;
}
const inFlightBundleLoads = new Map<string, BundleLoad>();
const sessionAcbCache = new Map<string, ReturnType<typeof extractAcbStreams>>();
// Remember only output URLs. Neither an evicted bank nor a replaced desktop
// converter should stay alive because another chapter might use its audio.
let sessionAudioUrls = new WeakMap<
  ConvertAudioFn,
  WeakMap<AcbCueStream, string>
>();

function nativeAudioUrlsFor(convert: ConvertAudioFn) {
  let urls = sessionAudioUrls.get(convert);
  if (!urls) {
    urls = new WeakMap();
    sessionAudioUrls.set(convert, urls);
  }
  return urls;
}

let activeGfl1Chapters = 0;
const chapterQueue: (() => void)[] = [];

async function withGfl1ChapterSlot<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (activeGfl1Chapters >= GFL1_MAX_CONCURRENT_CHAPTERS) {
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = chapterQueue.indexOf(wake);
        if (idx >= 0) chapterQueue.splice(idx, 1);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      chapterQueue.push(wake);
    });
  }
  clearTimeout(portraitIdleTimer);
  activeGfl1Chapters++;
  try {
    return await work();
  } finally {
    activeGfl1Chapters--;
    const next = chapterQueue.shift();
    if (next) next();
    else if (
      !activeGfl1Chapters &&
      [...sessionBundleCache.values()].some((item) => item.desktopPortrait)
    ) {
      // Only the verified desktop bridge has another copy on disk.
      portraitIdleTimer = setTimeout(() => {
        for (const [key, item] of sessionBundleCache) {
          if (item.desktopPortrait) sessionBundleCache.delete(key);
        }
      }, 30_000);
    }
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException('Aborted', 'AbortError'),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export function clearGfl1SessionCaches(): void {
  cachedResourceIndices.clear();
  cachedProfiles = null;
  cachedAudioTemplate = null;
  clearTimeout(portraitIdleTimer);
  sessionBundleCache.clear();
  imageSession = newImageSession();
  inFlightBundleLoads.clear();
  sessionAcbCache.clear();
  sessionAudioUrls = new WeakMap();
}

interface SerializedResourceIndex {
  v: 1;
  version: string;
  cdnBase: string;
  assetTextes?: ResdataBundleEntry;
  bg: [string, ResdataBundleEntry][];
  prefab: [string, ResdataBundleEntry][];
  acb: [string, ResdataBytesEntry][];
}

function serializeResourceIndex(
  idx: Gfl1ResourceIndex,
): SerializedResourceIndex {
  return {
    v: 1,
    version: idx.version,
    cdnBase: idx.cdnBase,
    assetTextes: idx.assetTextes,
    bg: [...idx.backgroundToBundle.entries()],
    prefab: [...idx.prefabToBundle.entries()],
    acb: [...idx.acbByLowerName.entries()],
  };
}

function deserializeResourceIndex(
  data: SerializedResourceIndex,
): Gfl1ResourceIndex | null {
  if (!data || data.v !== 1 || !Array.isArray(data.bg)) return null;
  return {
    version: data.version,
    cdnBase: data.cdnBase,
    assetTextes: data.assetTextes,
    backgroundToBundle: new Map(data.bg),
    prefabToBundle: new Map(data.prefab),
    acbByLowerName: new Map(data.acb),
  };
}

function buildResourceIndex(raw: Record<string, unknown>): Gfl1ResourceIndex {
  const baseBundles = (raw.BaseAssetBundles as RawResdataBundleEntry[]) ?? [];
  const addBundles = (raw.AddAssetBundles as RawResdataBundleEntry[]) ?? [];
  const bytesData = (raw.bytesData as ResdataBytesEntry[]) ?? [];

  let assetTextes: ResdataBundleEntry | undefined;
  const backgroundToBundle = new Map<string, ResdataBundleEntry>();
  const prefabToBundle = new Map<string, ResdataBundleEntry>();
  const acbByLowerName = new Map<string, ResdataBytesEntry>();

  for (const entry of [...baseBundles, ...addBundles]) {
    if (!entry?.assetBundleName || !entry?.resname) continue;
    const bundleName = entry.assetBundleName.toLowerCase();
    const isBackground = bundleName.startsWith('resource_avgtexture');
    const isPrefab = bundleName.startsWith('avgpicprefabs_');
    if (!isBackground && !isPrefab && bundleName !== 'asset_textes') continue;

    // The session keeps this index alive. Share one cache-sized record per
    // bundle without retaining the manifest's nested asset lists.
    const bundle = {
      assetBundleName: entry.assetBundleName,
      resname: entry.resname,
      sizeCompress: entry.sizeCompress,
      fileHashs: entry.fileHashs,
    };
    if (bundleName === 'asset_textes') {
      assetTextes = bundle;
      continue;
    }
    const target = isBackground ? backgroundToBundle : prefabToBundle;
    for (const res of entry.assetAllRes ?? []) {
      const name = (res.resName || '').replace(/\.[^.]+$/, '');
      if (name) target.set(name.toLowerCase(), bundle);
    }
  }

  for (const entry of bytesData) {
    if (!entry?.fileName || !entry?.resname) continue;
    acbByLowerName.set(entry.fileName.toLowerCase(), entry);
  }

  const rawUrl = String(raw.resHttpsUrl || raw.resUrl || GFL1_CDN_BASE);
  const cdnBase = rawUrl
    .replace(/^http:\/\//i, 'https://')
    .replace(/\/?$/, '/');

  return {
    version: String(raw.resVison || raw.clientVison || 'us'),
    cdnBase,
    assetTextes,
    backgroundToBundle,
    prefabToBundle,
    acbByLowerName,
  };
}

async function getResourceIndex(
  cache: Cache | undefined,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
  onProgress?: (received: number, total: number) => void,
  useCorsFriendlyCdn = false,
): Promise<Gfl1ResourceIndex> {
  const regionKey = useCorsFriendlyCdn ? 'cn' : 'us';
  const cacheUrl = `/private/gfl1/meta/resdata-index-${regionKey}.v3.json`;
  const manifestUrl = useCorsFriendlyCdn
    ? `${GFL1_CN_DATA_BASE}resdata_no_hash.json`
    : `${GFL1_DATA_BASE}resdata_no_hash.json`;

  let pending = cachedResourceIndices.get(regionKey);
  if (!pending) {
    pending = (async () => {
      try {
        const hit = await cache?.match(cacheUrl);
        if (hit) {
          const parsed = deserializeResourceIndex(
            (await hit.json()) as SerializedResourceIndex,
          );
          if (parsed) return parsed;
        }
      } catch {
        // Rebuild from upstream
      }
      const manifest = await fetchBytes(
        manifestUrl,
        undefined,
        fetchImpl,
        desktopFetch,
        undefined,
        (received, total) => {
          for (const listener of indexProgressListeners) {
            listener(received, total);
          }
        },
      );
      const built = buildResourceIndex(
        JSON.parse(new TextDecoder().decode(manifest)) as Record<
          string,
          unknown
        >,
      );
      try {
        await cache?.put(
          cacheUrl,
          new Response(JSON.stringify(serializeResourceIndex(built)), {
            headers: { 'content-type': 'application/json' },
          }),
        );
      } catch {
        // Non-fatal if cache storage is full
      }
      return built;
    })().catch((err) => {
      cachedResourceIndices.delete(regionKey);
      throw err;
    });
    cachedResourceIndices.set(regionKey, pending);
  }
  if (onProgress) indexProgressListeners.add(onProgress);
  try {
    return await raceWithAbort(pending, signal);
  } finally {
    if (onProgress) indexProgressListeners.delete(onProgress);
  }
}

async function getProfiles(
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
): Promise<string[]> {
  if (!cachedProfiles) {
    cachedProfiles = (async () => {
      const text = await fetchText(
        `${GFL1_DATA_BASE}asset/avgtxt/profiles.txt`,
        undefined,
        fetchImpl,
        desktopFetch,
      );
      return text.replace(/^\ufeff/, '').split(/\r?\n/);
    })().catch((err) => {
      cachedProfiles = null;
      throw err;
    });
  }
  return raceWithAbort(cachedProfiles, signal);
}

// Trim only on FIFO overflow. A cast that fits in the cache can request
// fresh expressions without rereading even a large bundle on every chapter.
function trimDesktopPortraits(incomingBytes: number) {
  let retained = incomingBytes;
  for (const [key, item] of [...sessionBundleCache].reverse()) {
    if (!item.desktopPortrait) continue;
    retained += item.bytes.byteLength;
    if (retained > DESKTOP_PORTRAIT_TRIM_BYTES) sessionBundleCache.delete(key);
  }
}

async function readCdnBinary(
  url: string,
  entry: ResdataFile,
  filename: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
  readCatalogAsset?: ReadCatalogAssetFn,
  progress?: ByteProgress,
  desktopPortraitKey?: string,
): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const { sizeCompress, fileHashs } = entry;
  const key = desktopPortraitKey ?? url;
  const cached = sessionBundleCache.get(key);
  if (cached) return cached.bytes;
  let pending = inFlightBundleLoads.get(key);
  if (!pending) {
    const listeners = new Set<ByteProgress>();
    const controller = new AbortController();
    const promise = (async () => {
      let bytes: Uint8Array<ArrayBuffer>;
      if (readCatalogAsset) {
        const sha1 =
          fileHashs?.length === 1
            ? fileHashs[0].replaceAll('-', '').toLowerCase()
            : '';
        if (!/^[0-9a-f]{40}$/.test(sha1))
          throw new Error(`Missing GFL1 transfer checksum for ${filename}.`);
        bytes = await readCatalogAsset({
          url,
          bytes: sizeCompress,
          sha1,
          filename,
        });
      } else {
        bytes = await fetchBytes(
          url,
          controller.signal,
          fetchImpl,
          desktopFetch,
          Math.max(sizeCompress || 0, 64 * 1024 * 1024),
          (received, expected) => {
            for (const notify of listeners)
              notify(received, expected || sizeCompress);
          },
        );
      }
      // A desktop read may finish after cancellation, a reset or a retry.
      if (inFlightBundleLoads.get(key)?.controller !== controller) return bytes;
      if (sessionBundleCache.size >= MAX_CACHED_BUNDLES) {
        const firstKey = sessionBundleCache.keys().next().value;
        if (firstKey) sessionBundleCache.delete(firstKey);
        if (desktopPortraitKey) trimDesktopPortraits(bytes.byteLength);
      }
      sessionBundleCache.set(key, {
        bytes,
        desktopPortrait: !!desktopPortraitKey,
      });
      return bytes;
    })().finally(() => {
      if (inFlightBundleLoads.get(key)?.controller === controller)
        inFlightBundleLoads.delete(key);
    });
    pending = { promise, listeners, controller };
    inFlightBundleLoads.set(key, pending);
  }
  // One event can request the same bundle from several stories at once.
  const notify: ByteProgress = (bytes, total) => progress?.(bytes, total);
  pending.listeners.add(notify);
  try {
    return await raceWithAbort(pending.promise, signal);
  } finally {
    pending.listeners.delete(notify);
    if (
      !pending.listeners.size &&
      inFlightBundleLoads.get(key) === pending &&
      (desktopPortraitKey || (!readCatalogAsset && !desktopFetch))
    ) {
      inFlightBundleLoads.delete(key);
      pending.controller.abort();
    }
  }
}

async function getAudioTemplate(
  index: Gfl1ResourceIndex,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
  readCatalogAsset?: ReadCatalogAssetFn,
) {
  if (!cachedAudioTemplate) {
    cachedAudioTemplate = (async () => {
      const entry = index.assetTextes;
      if (!entry) return { bgm: new Map(), sfx: new Map() };
      const url = `${index.cdnBase}${entry.resname}.ab`;
      const buf = await readCdnBinary(
        url,
        entry,
        `${entry.resname}.ab`,
        undefined,
        fetchImpl,
        desktopFetch,
        readCatalogAsset,
      );
      const env = load(buf);
      for (const obj of env.objects) {
        if (obj.type === 49) {
          const asset = obj.read() as {
            m_Name?: string;
            m_Script?: string | Uint8Array;
          };
          if (asset.m_Name === 'AudioTemplate' && asset.m_Script) {
            return parseGfl1AudioTemplate(
              typeof asset.m_Script === 'string'
                ? asset.m_Script
                : new TextDecoder().decode(asset.m_Script),
            );
          }
        }
      }
      return { bgm: new Map(), sfx: new Map() };
    })().catch((err) => {
      cachedAudioTemplate = null;
      throw err;
    });
  }
  // Cancel the caller's wait without breaking concurrent stories.
  return raceWithAbort(cachedAudioTemplate, signal);
}

// ---------- Live Catalog Sync ----------

export interface Gfl1LiveSyncOptions {
  signal?: AbortSignal;
  force?: boolean;
  fetchImpl?: FetchFn;
  desktopFetch?: DesktopFetchFn;
  onProgress?: (message: string) => void;
}

export interface Gfl1LiveSyncResult {
  version: string;
  addedEpisodes: number;
  addedEvents: number;
  skippedUnchanged: boolean;
}

export async function syncGfl1LiveCatalog(
  options: Gfl1LiveSyncOptions = {},
): Promise<Gfl1LiveSyncResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const desktopFetch =
    options.desktopFetch ??
    (typeof window !== 'undefined'
      ? window.onlystoryDesktop?.fetchAllowlisted
      : undefined);
  const signal = options.signal;

  options.onProgress?.('Checking Girls\u2019 Frontline 1 catalog\u2026');

  let remoteVersion = '';
  try {
    const versionText = await fetchText(
      `${GFL1_DATA_BASE}version.json`,
      signal,
      fetchImpl,
      desktopFetch,
    );
    const parsed = JSON.parse(versionText) as Record<string, unknown>;
    remoteVersion = String(
      parsed.data_version || parsed.client_version || parsed.version || '',
    );
  } catch {
    // Non-fatal; fall back to playback count version.
  }

  const existingSnapshot = getUserCatalogSnapshot();
  const previousSync = existingSnapshot.syncState.gfl1;
  const existingGfl1UserEpisodes = existingSnapshot.episodes.filter(
    (e) => e.game === 'gfl1',
  ).length;

  if (
    !options.force &&
    remoteVersion &&
    previousSync?.version === remoteVersion &&
    existingGfl1UserEpisodes > 0
  ) {
    return {
      version: remoteVersion,
      addedEpisodes: 0,
      addedEvents: 0,
      skippedUnchanged: true,
    };
  }

  options.onProgress?.('Fetching Girls\u2019 Frontline 1 story tables\u2026');
  const [playbackText, storyText, playbackLabelsText, storyLabelsText] =
    await Promise.all([
      fetchText(
        `${GFL1_DATA_BASE}stc/story_playback.json`,
        signal,
        fetchImpl,
        desktopFetch,
      ),
      fetchText(
        `${GFL1_DATA_BASE}stc/story_util.json`,
        signal,
        fetchImpl,
        desktopFetch,
      ),
      fetchText(
        `${GFL1_DATA_BASE}asset/table/story_playback.txt`,
        signal,
        fetchImpl,
        desktopFetch,
      ),
      fetchText(
        `${GFL1_DATA_BASE}asset/table/story_util.txt`,
        signal,
        fetchImpl,
        desktopFetch,
      ),
    ]);

  const playbackRows = JSON.parse(playbackText) as RawGfl1PlaybackRow[];
  const storyRows = JSON.parse(storyText) as RawGfl1StoryRow[];
  const labels = {
    ...parseGfl1LabelTable(playbackLabelsText),
    ...parseGfl1LabelTable(storyLabelsText),
  };

  const existingIds = new Set<string>([
    ...builtInEpisodeIds,
    ...existingSnapshot.episodes.map((e) => e.id),
  ]);

  const diff = diffGfl1Catalog({
    playbackRows,
    storyRows,
    labels,
    existingIds,
    version: remoteVersion || undefined,
  });

  if (diff.episodes.length > 0) {
    await upsertUserCatalog({
      episodes: diff.episodes,
      recipes: diff.recipes,
    });
  }

  await setGameSyncState('gfl1', {
    lastSyncedAt: new Date().toISOString(),
    version: diff.version,
    catalogUrl: `${GFL1_DATA_BASE}stc/story_playback.json`,
    discoveredCount: existingGfl1UserEpisodes + diff.episodes.length,
  });

  return {
    version: diff.version,
    addedEpisodes: diff.episodes.length,
    addedEvents: diff.newEventCount,
    skippedUnchanged: false,
  };
}

// ---------- On-Demand Chapter Downloader ----------

async function fetchGfl1ScriptText(
  script: string,
  rawPath: string | undefined,
  signal: AbortSignal | undefined,
  fetchImpl: FetchFn,
  desktopFetch?: DesktopFetchFn,
): Promise<string> {
  const baseCandidates = [
    ...(rawPath && rawPath !== script ? [rawPath] : []),
    script,
    `battleavg/${script}`,
    `va11/${script}`,
  ];
  const candidates = [
    ...new Set(baseCandidates.flatMap((c) => [c.toLowerCase(), c])),
  ];
  let lastError: unknown;
  for (const candidate of candidates) {
    const encoded = candidate
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    try {
      return await fetchText(
        `${GFL1_DATA_BASE}asset/avgtxt/${encoded}.txt`,
        signal,
        fetchImpl,
        desktopFetch,
      );
    } catch (error) {
      if (error instanceof Gfl1TimeoutError) throw error;
      lastError = error;
      signal?.throwIfAborted();
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to fetch GFL1 script: ${script}`);
}

async function hasCachedImage(cache: Cache, url: string, signal: AbortSignal) {
  try {
    signal.throwIfAborted();
    const hit = await raceWithAbort(cache.match(url), signal);
    return (
      hit?.ok &&
      hit.headers.get('content-type') === 'image/png' &&
      Number(hit.headers.get('content-length')) > 0
    );
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

async function canReusePortraits(
  cache: Cache,
  resolved: ResolvedPortraits,
  signal: AbortSignal,
) {
  for (const [, list] of resolved) {
    for (const image of list) {
      if (image && !(await hasCachedImage(cache, image.url, signal)))
        return false;
    }
  }
  return true;
}

async function storeImageInCache(
  cache: Cache,
  textureUrls: Map<string, string>,
  texAsset: Asset<'Texture2D'>,
  bundle: string,
  signal: AbortSignal,
): Promise<string> {
  const key = `${bundle}:${texAsset.pathId}`;
  const existing = textureUrls.get(key);
  if (existing && (await hasCachedImage(cache, existing, signal)))
    return existing;
  // Only the codec worker can initialize the decoder under the desktop CSP.
  // Transfer this texture's bytes without detaching the shared Unity bundle.
  const texture = texAsset.reader.read() as Texture2DData;
  const imageData = new Uint8Array(texture.imageData);
  const { png, sha256 } = await getBaWorkerPool().runTask<{
    png: Uint8Array<ArrayBuffer>;
    sha256: string;
  }>(
    {
      type: 'decode-texture',
      texture: {
        m_Width: texture.m_Width,
        m_Height: texture.m_Height,
        m_TextureFormat: texture.m_TextureFormat,
        m_DownscaleFallback: texture.m_DownscaleFallback,
        m_IsAlphaChannelOptional: texture.m_IsAlphaChannelOptional,
        m_PlatformBlob: texture.m_PlatformBlob?.slice(),
        platform: texture.platform,
        imageData,
      },
    },
    [imageData.buffer],
    signal,
  );
  const hash = sha256.slice(0, 20);
  const url = `/private/gfl1/images/${hash}.png`;
  if (!(await hasCachedImage(cache, url, signal))) {
    await cache.put(
      url,
      new Response(png, {
        headers: {
          'content-type': 'image/png',
          'content-length': String(png.byteLength),
        },
      }),
    );
  }
  signal.throwIfAborted();
  textureUrls.set(key, url);
  return url;
}

export async function downloadDynamicGfl1Chapter(
  episode: Episode,
  cache: Cache,
  signal: AbortSignal,
  onProgress?: (progress: DownloadProgress & { fraction: number }) => void,
  overrides?: {
    fetchImpl?: FetchFn;
    desktopFetch?: DesktopFetchFn;
    readCatalogAsset?: ReadCatalogAssetFn;
    convertAudio?: ConvertAudioFn;
  },
): Promise<string[]> {
  // A reset detaches outstanding imports from the new session.
  const images = imageSession;
  return withGfl1ChapterSlot(signal, async () => {
    const fetchImpl = overrides?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const desktopFetch =
      overrides?.desktopFetch ??
      (typeof window !== 'undefined'
        ? window.onlystoryDesktop?.fetchAllowlisted
        : undefined);
    const readCatalogAsset =
      overrides?.readCatalogAsset ??
      (typeof window !== 'undefined'
        ? window.onlystoryDesktop?.readCatalogAsset
        : undefined);
    const nativeAudio =
      overrides?.convertAudio ??
      (typeof window !== 'undefined'
        ? window.onlystoryDesktop?.convertAudio
        : undefined);
    const nativeUrls = nativeAudio && nativeAudioUrlsFor(nativeAudio);

    const recipe = getDynamicRecipe(episode.id);
    const gfl1Recipe = recipe?.kind === 'gfl1-live' ? recipe : undefined;
    const script = gfl1Recipe?.script ?? episode.id.replace(/^gfl1-/, '');
    const contentUrl =
      gfl1Recipe?.contentUrl ??
      episode.content?.url ??
      `/private/gfl1/stories/${encodeURIComponent(script)}.json`;

    let done = 0;
    let total = 2;
    let bytesTransferred = 0;
    let lastReport = -Infinity;
    // The actual bundle count is unknown until the index and script arrive.
    // Keep metadata in the first 10% so discovering more files never moves
    // the indicator backwards. Leave part of each bundle step for decoding.
    const report = (partial = 0, fraction = 0, message?: string) => {
      onProgress?.({
        bytes: bytesTransferred + partial,
        total: 0,
        filesDone: done,
        filesTotal: total,
        fraction:
          total === 2
            ? fraction * 0.1
            : 0.1 + (0.9 * (done - 2 + fraction)) / (total - 2),
        message,
      });
    };
    const bundleProgress: ByteProgress = (received, expected) => {
      const now = Date.now();
      if (now - lastReport < 150) return;
      lastReport = now;
      report(
        received,
        expected ? Math.min(0.9, (received / expected) * 0.9) : 0,
        'Downloading original files',
      );
    };
    report();

    // Browser mode uses the CN CDN manifest because gf-cn.cdn.sunborngame.com
    // sends Access-Control-Allow-Origin: *, whereas gfus-cdn omits CORS headers.
    const useCorsFriendlyCdn =
      !desktopFetch && !readCatalogAsset && !overrides?.fetchImpl;
    let lastIndexReport = -Infinity;
    let readingMetadata = true;
    const [scriptText, profiles, index] = await Promise.all([
      fetchGfl1ScriptText(
        script,
        gfl1Recipe?.rawPath,
        signal,
        fetchImpl,
        desktopFetch,
      ),
      getProfiles(signal, fetchImpl, desktopFetch),
      getResourceIndex(
        cache,
        signal,
        fetchImpl,
        desktopFetch,
        (received, expected) => {
          const now = Date.now();
          if (!readingMetadata || now - lastIndexReport < 150) return;
          lastIndexReport = now;
          bytesTransferred = received;
          const indexFraction =
            expected > 0
              ? Math.min(0.95, received / expected)
              : Math.min(0.95, received / (28 * 1024 * 1024));
          report(0, indexFraction);
        },
        useCorsFriendlyCdn,
      ),
    ]).finally(() => {
      // Another chapter may still be using this index after a script failure.
      readingMetadata = false;
    });
    done += 2;
    bytesTransferred += scriptText.length;
    report(0, 1);

    const bgIds = extractGfl1BackgroundIds(scriptText);
    const expressionMap = extractGfl1ExpressionRequests(scriptText);
    const audioCues = extractGfl1AudioCues(scriptText);

    const cachedFiles = new Set<string>();
    const backgrounds: Record<
      string,
      { name: string; url?: string; color?: string }
    > = {};
    const portraits: Record<string, PortraitList> = {};
    const audio: Record<string, string> = {};
    const sfx: Record<string, string> = {};

    // Group backgrounds by their .ab bundle so each bundle is fetched once
    const bgBundles = new Map<
      string,
      { entry: ResdataBundleEntry; targets: { id: number; name: string }[] }
    >();
    for (const id of bgIds) {
      const name = profiles[id];
      if (!name) continue;
      const lower = name.toLowerCase();
      if (lower === 'black' || lower === 'white') {
        backgrounds[String(id)] = {
          name,
          color: lower === 'black' ? '#000000' : '#ffffff',
        };
        continue;
      }
      const entry = index.backgroundToBundle.get(lower);
      if (!entry) {
        backgrounds[String(id)] = { name };
        continue;
      }
      backgrounds[String(id)] = { name };
      const bucket = bgBundles.get(entry.resname) ?? { entry, targets: [] };
      bucket.targets.push({ id, name });
      bgBundles.set(entry.resname, bucket);
    }

    // Group portraits by their avgpicprefabs_*.ab bundle
    const portraitBundles = new Map<
      string,
      {
        entry: ResdataBundleEntry;
        characters: { name: string; expressions: Set<number> }[];
      }
    >();
    for (const [charName, expressions] of expressionMap) {
      const entry = index.prefabToBundle.get(charName.toLowerCase());
      if (!entry) continue;
      const bucket = portraitBundles.get(entry.resname) ?? {
        entry,
        characters: [],
      };
      bucket.characters.push({ name: charName, expressions });
      portraitBundles.set(entry.resname, bucket);
    }

    const audioTemplate =
      audioCues.bgm.length > 0 || audioCues.sfx.length > 0
        ? await getAudioTemplate(
            index,
            signal,
            fetchImpl,
            desktopFetch,
            readCatalogAsset,
          )
        : { bgm: new Map(), sfx: new Map() };

    const audioJobs: {
      kind: 'bgm' | 'sfx';
      cue: string;
      stream: string;
      bankEntry: ResdataBytesEntry;
    }[] = [];
    for (const [kind, cueList] of [
      ['bgm', audioCues.bgm],
      ['sfx', audioCues.sfx],
    ] as const) {
      const map = kind === 'bgm' ? audioTemplate.bgm : audioTemplate.sfx;
      for (const cue of cueList) {
        const mapped = map.get(cue) ?? {
          stream: cue,
          bank: kind === 'sfx' ? 'AVG' : 'BGM',
        };
        // Some catalogs split the BGM bank into individual tracks.
        const bankEntry =
          index.acbByLowerName.get(`${mapped.bank.toLowerCase()}.acb`) ??
          (kind === 'bgm'
            ? index.acbByLowerName.get(`${mapped.stream.toLowerCase()}.acb`)
            : undefined);
        if (bankEntry) {
          audioJobs.push({
            kind,
            cue,
            stream: mapped.stream,
            bankEntry,
          });
        }
      }
    }

    total = 2 + bgBundles.size + portraitBundles.size + audioJobs.length + 1;
    report();

    // 1. Extract backgrounds
    for (const { entry, targets } of bgBundles.values()) {
      signal.throwIfAborted();
      try {
        const url = `${index.cdnBase}${entry.resname}.ab`;
        const buf = await readCdnBinary(
          url,
          entry,
          `${entry.resname}.ab`,
          signal,
          fetchImpl,
          desktopFetch,
          readCatalogAsset,
          bundleProgress,
        );
        bytesTransferred += buf.byteLength;
        report(0, 0.9, 'Processing images');
        const env = load(buf);
        const wantedByLower = new Map(
          targets.map((t) => [t.name.toLowerCase(), t]),
        );
        for (const asset of env.assets('Texture2D')) {
          const matched = asset.name
            ? wantedByLower.get(asset.name.toLowerCase())
            : undefined;
          if (!matched) continue;
          const cachedUrl = await storeImageInCache(
            cache,
            images.textureUrls,
            asset,
            entry.resname,
            signal,
          );
          backgrounds[String(matched.id)] = {
            name: matched.name,
            url: cachedUrl,
          };
          cachedFiles.add(cachedUrl);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Gfl1TimeoutError) throw error;
        console.warn(
          'GFL1 background bundle failed:',
          entry.assetBundleName,
          error,
        );
      }
      done++;
      lastReport = -Infinity;
      report();
    }

    // 2. Extract portraits
    const finishPortraitBundle = () => {
      done++;
      lastReport = -Infinity;
      report();
    };
    for (const { entry, characters } of portraitBundles.values()) {
      signal.throwIfAborted();
      const url = `${index.cdnBase}${entry.resname}.ab`;
      const source = readCatalogAsset
        ? JSON.stringify([url, entry.sizeCompress, entry.fileHashs])
        : undefined;
      const request =
        source &&
        JSON.stringify([
          source,
          characters.map(({ name, expressions }) => [
            name,
            [...expressions].sort((a, b) => a - b),
          ]),
        ]);
      const previous = request && images.portraits.get(request);
      if (previous && (await canReusePortraits(cache, previous, signal))) {
        signal.throwIfAborted();
        for (const [name, list] of previous) {
          portraits[name] = list;
          for (const image of list) if (image) cachedFiles.add(image.url);
        }
        finishPortraitBundle();
        continue;
      }
      let buf: Uint8Array<ArrayBuffer> | undefined;
      try {
        buf = await readCdnBinary(
          url,
          entry,
          `${entry.resname}.ab`,
          signal,
          fetchImpl,
          desktopFetch,
          readCatalogAsset,
          bundleProgress,
          source,
        );
        bytesTransferred += buf.byteLength;
        report(0, 0.9, 'Processing images');
        const env = load(buf);

        const resolved: ResolvedPortraits = [];
        const gameObjectNames = new Map<bigint, string>();
        const texturesByPathId = new Map<bigint, Asset<'Texture2D'>>();
        for (const obj of env.objects) {
          if (obj.type === 1) {
            const go = obj.read() as { m_Name?: string };
            if (go.m_Name) gameObjectNames.set(obj.pathId, go.m_Name);
          }
        }
        for (const asset of env.assets('Texture2D')) {
          texturesByPathId.set(asset.pathId, asset);
        }

        const wantedByLower = new Map(
          characters.map((c) => [c.name.toLowerCase(), c]),
        );

        for (const obj of env.objects) {
          if (obj.type !== 114) continue;
          const tt = (
            typeof (obj as { readTypeTree?: () => unknown }).readTypeTree ===
            'function'
              ? (obj as { readTypeTree: () => unknown }).readTypeTree()
              : obj.read()
          ) as {
            picAlpha?: { m_FileID?: number; m_PathID?: bigint }[];
            imageName?: string;
            m_GameObject?: { m_FileID?: number; m_PathID?: bigint };
          } | null;
          if (!tt || !Array.isArray(tt.picAlpha)) continue;

          const goName =
            tt.m_GameObject?.m_PathID !== undefined
              ? gameObjectNames.get(tt.m_GameObject.m_PathID)
              : undefined;
          const candidate =
            (goName && wantedByLower.get(goName.toLowerCase())) ||
            (tt.imageName && wantedByLower.get(tt.imageName.toLowerCase()));
          if (!candidate) continue;

          const exprList: PortraitList = [];
          for (let i = 0; i < tt.picAlpha.length; i++) {
            if (!candidate.expressions.has(i)) {
              exprList.push(null);
              continue;
            }
            const ptr = tt.picAlpha[i];
            const tex =
              ptr && ptr.m_PathID
                ? texturesByPathId.get(ptr.m_PathID)
                : undefined;
            if (!tex) {
              exprList.push(null);
              continue;
            }
            const cachedUrl = await storeImageInCache(
              cache,
              images.textureUrls,
              tex,
              source ?? url,
              signal,
            );
            exprList.push({
              name: tex.name || `${candidate.name}_${i}`,
              url: cachedUrl,
            });
            cachedFiles.add(cachedUrl);
          }
          portraits[candidate.name] = exprList;
          resolved.push([candidate.name, exprList]);
        }
        // Preserve Unity's order and null slots. Never memoize a partial or
        // ambiguous match, even when the chapter can still compile.
        signal.throwIfAborted();
        if (
          request &&
          resolved.length === characters.length &&
          resolved.reduce((count, [, list]) => count + list.length, 0) <=
            MAX_PORTRAIT_SLOTS_PER_REQUEST &&
          characters.every(({ name, expressions }) =>
            [...expressions].every((i) => portraits[name]?.[i]),
          )
        ) {
          if (
            images.portraits.size >= MAX_PORTRAIT_REQUESTS &&
            !images.portraits.has(request)
          ) {
            const oldest = images.portraits.keys().next().value;
            if (oldest) images.portraits.delete(oldest);
          }
          images.portraits.set(request, resolved);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Gfl1TimeoutError) throw error;
        // A failed parse must not poison a retry or evict a newer read.
        if (source && buf && sessionBundleCache.get(source)?.bytes === buf)
          sessionBundleCache.delete(source);
        console.warn(
          'GFL1 portrait bundle failed:',
          entry.assetBundleName,
          error,
        );
      }
      finishPortraitBundle();
    }

    // 3. Convert named CRI streams via native FFmpeg or its browser worker.
    for (const job of audioJobs) {
      signal.throwIfAborted();
      try {
        const bankUrl = `${index.cdnBase}${job.bankEntry.resname}.dat`;
        let streams = sessionAcbCache.get(bankUrl);
        if (!streams) {
          const datBytes = await readCdnBinary(
            bankUrl,
            job.bankEntry,
            `${job.bankEntry.resname}.dat`,
            signal,
            fetchImpl,
            desktopFetch,
            readCatalogAsset,
            bundleProgress,
          );
          bytesTransferred += datBytes.byteLength;
          const unzipped = unzipSync(datBytes);
          const acbBytes = Object.values(unzipped)[0];
          streams = acbBytes ? extractAcbStreams(acbBytes) : new Map();
          if (sessionAcbCache.size > 12) {
            const firstKey = sessionAcbCache.keys().next().value;
            if (firstKey) sessionAcbCache.delete(firstKey);
          }
          sessionAcbCache.set(bankUrl, streams);
        }
        const stream = findAcbStream(streams, job.stream);
        if (stream && (stream.format === 'hca' || stream.format === 'adx')) {
          report(0, 0.9, 'Processing audio');
          // Browser encoding is expensive and cues recur across stories. Key
          // the local conversion by its source so a cache hit skips FFmpeg.
          const browserUrl = nativeAudio
            ? undefined
            : `/private/gfl1/audio/web-v1-${(await sha256Hex(stream.bytes)).slice(0, 20)}.ogg`;
          let audioUrl = browserUrl ?? nativeUrls?.get(stream);
          if (!audioUrl || !(await cache.match(audioUrl))) {
            signal.throwIfAborted();
            // Worker writes transfer ownership. Never detach the shared bank.
            const input = new Uint8Array(stream.bytes);
            const ogg = nativeAudio
              ? await nativeAudio(stream.format, input)
              : await convertBrowserAudio(stream.format, input, signal);
            signal.throwIfAborted();
            // After eviction a fresh encode can have different output bytes.
            audioUrl =
              browserUrl ??
              `/private/gfl1/audio/${(await sha256Hex(ogg)).slice(0, 20)}.ogg`;
            if (browserUrl || !(await cache.match(audioUrl)))
              await cache.put(
                audioUrl,
                new Response(ogg, {
                  headers: {
                    'content-type': 'audio/ogg',
                    'content-length': String(ogg.byteLength),
                  },
                }),
              );
          }
          signal.throwIfAborted();
          nativeUrls?.set(stream, audioUrl);
          if (job.kind === 'bgm') audio[job.cue] = audioUrl;
          else sfx[job.cue] = audioUrl;
          cachedFiles.add(audioUrl);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Gfl1TimeoutError || !nativeAudio) throw error;
        console.warn('GFL1 audio cue failed:', job.cue, error);
      }
      done++;
      lastReport = -Infinity;
      report();
    }

    // 4. Compile GFL1 story program and save to Cache Storage
    signal.throwIfAborted();
    const compiled = compileScript(script, scriptText, {
      backgrounds,
      portraits,
      audio,
      sfx,
    });
    const encodedProgram = new TextEncoder().encode(JSON.stringify(compiled));
    await cache.put(
      contentUrl,
      new Response(encodedProgram, {
        headers: {
          'content-type': 'application/json',
          'content-length': String(encodedProgram.byteLength),
        },
      }),
    );
    cachedFiles.add(contentUrl);
    done = total;
    report();

    return [...cachedFiles];
  });
}
