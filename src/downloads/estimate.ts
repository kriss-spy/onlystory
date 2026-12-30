import { gamePreferences, type Episode, type Preferences } from '../model';
import type { BaEstimate } from './ba/output-cache.mjs';
import {
  canonicalMediaPath,
  matchMedia,
  MEDIA_CACHE,
  responseBytes,
  selectedSceneFiles,
} from '../media-storage';
import { isBaImport } from './providers';
import { baDownloadById } from './ba-catalog';
import { baEstimateIndex } from '../../scripts/ba-bundled-data';

const PJSK_LOOKUP_BATCH = 8;

async function isSmallCacheEmpty(cache: Cache) {
  try {
    // Storage usage is only a hint to avoid enumerating a large library.
    // Only the media cache's own keys can confirm it is empty.
    const usage = (await navigator.storage?.estimate?.())?.usage;
    if (usage == null || usage >= 1024 * 1024) return false;
    return (await cache.keys()).length === 0;
  } catch {
    return false;
  }
}

export interface DownloadEstimate {
  bytes: number;
  reusedBytes: number;
  files: number;
  unknownFiles: number;
  originals: boolean;
}

// On a first install no receipt or database chapter can be reused. Check
// both cache names in one snapshot, without creating either cache.
async function estimateUncachedBa(
  episodes: Episode[],
  signal: AbortSignal,
): Promise<DownloadEstimate | undefined> {
  if (
    !episodes.length ||
    episodes.some(
      (episode) =>
        episode.game !== 'ba' || episode.dynamicSource || episode.acquisition,
    )
  )
    return;
  let names: string[];
  try {
    names = await caches.keys();
  } catch {
    return;
  }
  signal.throwIfAborted();
  if (
    !Array.isArray(names) ||
    names.some((name) => typeof name !== 'string') ||
    names.includes('onlystory.ba-output.v1') ||
    names.includes('onlystory.ba-source.v1')
  )
    return;
  const unique = new Set<number>();
  let bytes = 0;
  for (const episode of episodes) {
    const entry = baDownloadById.get(episode.id);
    if (!entry) return;
    const version = baEstimateIndex.versions[entry.group];
    const base = '/private/ba-jp/' + entry.group + '/';
    if (
      !version ||
      episode.content?.url !== base + 'chapter.json?v=' + version ||
      episode.content.sceneUrl !== base + 'scenes.json?v=' + version ||
      !Array.isArray(entry.inputs) ||
      !entry.inputs.length
    )
      return;
    let total = 0;
    for (const id of entry.inputs) {
      const input = baEstimateIndex.inputs[id];
      if (!Number.isSafeInteger(id) || !Array.isArray(input)) return;
      const [identity, size] = input;
      if (
        !Number.isSafeInteger(identity) ||
        identity < 0 ||
        !Number.isSafeInteger(size) ||
        size <= 0
      )
        return;
      total += size;
      if (unique.has(identity)) continue;
      unique.add(identity);
      bytes += size;
    }
    if (total !== entry.downloadBytes) return;
  }
  return {
    bytes,
    reusedBytes: 0,
    files: unique.size,
    unknownFiles: 0,
    originals: true,
  };
}

/** Unique pinned input bytes, checked against this device before any transfer. */
export async function estimateDownloads(
  episodes: Episode[],
  signal: AbortSignal,
  preferences?: Preferences,
): Promise<DownloadEstimate> {
  signal.throwIfAborted();
  const uncached = await estimateUncachedBa(episodes, signal);
  signal.throwIfAborted();
  if (uncached) return uncached;
  const baEstimate: BaEstimate = { signal, checks: new Map() };
  const cache = await caches.open(MEDIA_CACHE);
  const unique = new Map<string, { bytes?: number; reused: boolean }>();
  let pjskCacheEmpty: boolean | undefined;
  let originals = false;
  for (const episode of episodes) {
    signal.throwIfAborted();
    const dynamicBa =
      episode.acquisition === 'ba-live-v1' ||
      episode.dynamicSource?.kind === 'ba-live' ||
      episode.dynamicSource?.kind === 'ba-local';
    const dynamicPjsk =
      episode.acquisition === 'pjsk-live-v1' ||
      episode.dynamicSource?.kind === 'pjsk-live';
    const dynamicGfl1 =
      episode.game === 'gfl1' &&
      (episode.acquisition === 'gfl1-live-v1' ||
        episode.dynamicSource?.kind === 'gfl1-live' ||
        episode.content?.format === 'gfl1-story-v1');
    if (dynamicBa || dynamicPjsk || dynamicGfl1) {
      if (dynamicBa) originals = true;
      unique.set(`dynamic:${episode.id}`, {
        bytes: undefined,
        reused: false,
      });
    } else if (isBaImport(episode)) {
      originals = true;
      const { loadBaRecipe } = await import('./ba-catalog');
      const { requiredBaInputs } = await import('./ba/output-cache.mjs');
      const recipe = await loadBaRecipe(episode, signal);
      signal.throwIfAborted();
      const missing = new Set(
        (await requiredBaInputs(recipe, baEstimate)).map(
          (input) => input.sha256,
        ),
      );
      for (const input of recipe.inputs) {
        const key = `ba-original:${input.sha256}`;
        const previous = unique.get(key);
        unique.set(key, {
          bytes: input.bytes,
          reused: (previous?.reused ?? true) && !missing.has(input.sha256),
        });
      }
    } else if (episode.acquisition) {
      const { loadPjskRecipe } = await import('./pjsk');
      const recipe = await loadPjskRecipe(episode, signal);
      signal.throwIfAborted();
      pjskCacheEmpty ??=
        episodes.length > 1 && (await isSmallCacheEmpty(cache));
      const files = [
        recipe.scenario,
        ...recipe.media.files.filter((file) => file.sourceUrl),
        ...(recipe.extraFiles ?? []),
      ];
      for (let i = 0; i < files.length; i += PJSK_LOOKUP_BATCH) {
        signal.throwIfAborted();
        await Promise.all(
          files.slice(i, i + PJSK_LOOKUP_BATCH).map(async (file) => {
            if (unique.has(file.url)) return;
            // Reserve the URL before awaiting so duplicates in this batch skip it.
            const entry = { bytes: file.bytes, reused: false };
            unique.set(file.url, entry);
            if (!pjskCacheEmpty)
              entry.reused = !!(await matchMedia(cache, file.url));
          }),
        );
      }
    } else {
      const program =
        episode.renderer?.id === 'gfl2-event'
          ? (episode.renderer.payload as {
              files?: { url: string; bytes: number }[];
            })
          : undefined;
      const sizes = new Map(
        program?.files?.map((file) => [file.url, file.bytes]),
      );
      const selectedPreferences = preferences
        ? gamePreferences(preferences, episode.game)
        : undefined;
      const selected =
        program?.files && selectedPreferences
          ? new Set(
              selectedSceneFiles(
                program as Parameters<typeof selectedSceneFiles>[0],
                selectedPreferences.voice,
                selectedPreferences.textVariant,
              ),
            )
          : undefined;
      const inventory = new Set(program?.files?.map((file) => file.url));
      for (const path of episode.assets.filter(
        (path) => !inventory.has(path) || !selected || selected.has(path),
      )) {
        const key = await canonicalMediaPath(cache, path);
        if (unique.has(key)) continue;
        const response = await matchMedia(cache, path);
        unique.set(key, {
          bytes:
            sizes.get(path) ??
            (response ? await responseBytes(response) : undefined),
          reused: !!response,
        });
      }
    }
  }
  signal.throwIfAborted();
  const estimate: DownloadEstimate = {
    bytes: 0,
    reusedBytes: 0,
    files: unique.size,
    unknownFiles: 0,
    originals,
  };
  for (const file of unique.values()) {
    if (file.bytes == null) estimate.unknownFiles++;
    else if (file.reused) estimate.reusedBytes += file.bytes;
    else estimate.bytes += file.bytes;
  }
  return estimate;
}
