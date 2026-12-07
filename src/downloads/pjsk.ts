import type { Episode } from '../model';
import type { Program } from '../playback/pjsk/types';
import {
  compilePjskEpisode,
  compilePjskDownloadText,
} from '../../scripts/pjsk-program.mjs';
import { decodeScenario } from '../../scripts/pjsk-scenario-core.mjs';
import recipeData from './pjsk-mmj-01-01.json' with { type: 'json' };
import { md5 } from '@noble/hashes/legacy.js';
import { gunzipSync } from 'fflate';
import { pjskDownloadById } from './pjsk-catalog';
import type { PjskRecipe, PjskFile } from './pjsk-recipe';
import { withMediaLock } from '../media-lock';
import { isPjskPlaybackFile } from './pjsk-playback-files';
import {
  hydratePjskVerifiedIndex,
  isCachedPjskFileValid,
  recordVerifiedPjskFile,
  flushPjskVerifiedIndex,
  pjskFileSignature,
} from './pjsk-verified-index';

export const recipe = recipeData;
export const PJSK_MAX_CONCURRENT_CHAPTERS = 3;
export const PJSK_MAX_CONCURRENT_FILES = 12;
export const PJSK_PER_HOST_CONCURRENCY = 10;
const PJSK_CACHE_CHECK_CONCURRENCY = 24;

type File = PjskFile;
export interface DownloadProgress {
  bytes: number;
  total: number;
  filesDone: number;
  filesTotal: number;
  message?: string;
}
export interface PjskDownloadOptions {
  maxConcurrentFiles?: number;
  maxPerHost?: number;
}
const hash = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
export const verifyPjskFile = async (
  bytes: Uint8Array<ArrayBuffer>,
  file: PjskFile,
) =>
  bytes.byteLength === file.bytes &&
  (file.sha256
    ? (await hash(bytes)) === file.sha256
    : !!file.md5 &&
      Array.from(md5(bytes), (n) => n.toString(16).padStart(2, '0')).join(
        '',
      ) === file.md5);
const expectedHash = (url: string) => {
  const match =
    /^\/private\/pjsk\/assets\/([a-f0-9]{64})(?:\.[a-z0-9.]+)?$/.exec(url);
  if (!match) throw new Error('Invalid pinned chapter asset path.');
  return match[1];
};
export function isPjskSourceFile(file: PjskFile) {
  const source = file.sourceUrl;
  if (
    !Number.isSafeInteger(file.bytes) ||
    file.bytes <= 0 ||
    !(
      source?.startsWith('https://storage.sekai.best/') ||
      source?.startsWith('https://raw.githubusercontent.com/Sekai-World/')
    )
  )
    return false;
  if (!file.sha256)
    return (
      /^\/private\/pjsk\/remote\/[a-f0-9]{64}\.mp3$/.test(file.url) &&
      /^[a-f0-9]{32}$/.test(file.md5 ?? '')
    );
  try {
    return expectedHash(file.url) === file.sha256;
  } catch {
    return false;
  }
}

/** Rebuild the reviewed model settings using verified original settings and local paths. */
export function rewriteModel(
  original: unknown,
  model: PjskRecipe['models'][number],
  chapter: PjskRecipe = recipe as unknown as PjskRecipe,
) {
  const settings = structuredClone(original) as {
    FileReferences: {
      Textures: string[];
      Motions?: unknown;
      Expressions?: unknown;
      [key: string]: unknown;
    };
  };
  const refs = settings.FileReferences;
  if (model.references) {
    if (!refs) throw new Error('Missing original model settings.');
    settings.FileReferences = structuredClone(model.references) as typeof refs;
    return settings;
  }
  const source = chapter.media.files.find(
    (file) => file.url === model.original,
  )?.sourceUrl;
  if (!source || !refs) throw new Error('Missing original model settings.');
  const local = (reference: string) => {
    const url = new URL(reference, source).href;
    const file = chapter.media.files.find(
      (file) => file.sourceUrl === url || file.sourceUrl === url.toLowerCase(),
    );
    if (!file) throw new Error(`Unresolved model dependency: ${reference}`);
    return file.url;
  };
  for (const key of ['Moc', 'Physics', 'Pose', 'DisplayInfo', 'UserData'])
    if (refs[key]) {
      if (typeof refs[key] !== 'string')
        throw new Error('Invalid model reference.');
      refs[key] = local(refs[key]);
    }
  refs.Textures = refs.Textures.map(local);
  refs.Motions = model.motions;
  delete refs.Expressions;
  return settings;
}

/** Same native command compiler as the maintainer importer, run on downloaded text. */
export function compileChapter(
  source: unknown,
  chapter: PjskRecipe = recipe as unknown as PjskRecipe,
  options: { tolerant?: boolean } = {},
) {
  const scenario = source as { ScenarioId?: string };
  if (
    scenario.ScenarioId !==
    (chapter.sourceScenarioId ?? chapter.entry.scenarioId)
  )
    throw new Error('The downloaded script is for another chapter.');
  const program = compilePjskEpisode(
    {
      entry: chapter.entry,
      scenario: (() => {
        const decoded = decodeScenario(source, chapter.entry.scenarioId, {
          sourceScenarioId: chapter.sourceScenarioId,
        });
        decoded.issues = decoded.issues.filter((value) => {
          const issue = value as {
            code: string;
            kind: string;
            reference: string;
            at: number;
          };
          return !chapter.issueResolutions?.some(
            (resolved) =>
              issue.code === 'invalid-media-reference' &&
              issue.kind === resolved.kind &&
              issue.reference === resolved.reference &&
              resolved.locations.includes(issue.at),
          );
        });
        return decoded;
      })(),
      report: { sourceIdentity: { sourceSha256: chapter.scenario.sha256 } },
    },
    chapter.media as Program['media'],
    options,
  );
  return {
    program,
    text: compilePjskDownloadText(
      program,
      chapter.version >= 2 ? chapter.program.url : undefined,
    ),
  };
}

const recipes = import.meta.glob('./pjsk-recipes/*.json.gz', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
export async function loadPjskRecipe(
  episode: Episode,
  signal: AbortSignal,
): Promise<PjskRecipe> {
  if (episode.acquisition === recipe.id && episode.id === recipe.entry.id)
    return recipe as unknown as PjskRecipe;
  const descriptor = pjskDownloadById.get(episode.id);
  if (!descriptor || episode.acquisition !== descriptor.episode.acquisition)
    throw new Error('No direct download recipe for this chapter.');
  const url = recipes['./pjsk-recipes/' + descriptor.recipe];
  const instructions = await caches.open('onlystory.pjsk-recipes.v1');
  const response =
    (await instructions.match(url)) ?? (await fetch(url, { signal }));
  if (!response.ok)
    throw new Error(
      'Chapter download instructions are unavailable. Reopen the app online and retry.',
    );
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (
    bytes.length !== descriptor.bytes ||
    (await hash(bytes)) !== descriptor.sha256
  )
    throw new Error(
      'Chapter download instructions failed their checksum. Update the app and retry.',
    );
  const chapter = JSON.parse(
    new TextDecoder().decode(gunzipSync(bytes)),
  ) as PjskRecipe;
  if (
    chapter.version !== 2 ||
    chapter.id !== episode.acquisition ||
    chapter.entry.id !== episode.id ||
    chapter.program.url !==
      (episode.renderer?.payload as { url: string })?.url ||
    chapter.text.url !== episode.content?.url
  )
    throw new Error('Chapter download instructions do not match this story.');
  await instructions.put(url, new Response(bytes));
  return chapter;
}

// Bounded multi-chapter concurrency with shared global/per-host HTTP/2 fetch
// pool and in-flight file deduplication across concurrent chapters.
let activeChapters = 0;
const waitingChapters: (() => void)[] = [];
async function slot(signal: AbortSignal) {
  signal.throwIfAborted();
  if (activeChapters < PJSK_MAX_CONCURRENT_CHAPTERS) {
    activeChapters++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const next = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      const index = waitingChapters.indexOf(next);
      if (index >= 0) waitingChapters.splice(index, 1);
      reject(signal.reason);
    };
    waitingChapters.push(next);
    signal.addEventListener('abort', abort, { once: true });
  });
}
function release() {
  const next = waitingChapters.shift();
  if (next) next();
  else activeChapters--;
}

interface HostWaiter {
  host: string;
  maxGlobal: number;
  maxPerHost: number;
  resolve: () => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal;
  onAbort: () => void;
}

let activeNetwork = 0;
const activeByHost = new Map<string, number>();
const networkWaiters: HostWaiter[] = [];

function canAcquireNetwork(
  host: string,
  maxGlobal: number,
  maxPerHost: number,
) {
  return (
    activeNetwork < maxGlobal && (activeByHost.get(host) ?? 0) < maxPerHost
  );
}

function drainNetworkWaiters() {
  for (let i = 0; i < networkWaiters.length;) {
    const waiter = networkWaiters[i];
    if (canAcquireNetwork(waiter.host, waiter.maxGlobal, waiter.maxPerHost)) {
      networkWaiters.splice(i, 1);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      activeNetwork++;
      activeByHost.set(waiter.host, (activeByHost.get(waiter.host) ?? 0) + 1);
      waiter.resolve();
    } else {
      i++;
    }
  }
}

async function acquireNetworkSlot(
  host: string,
  signal: AbortSignal,
  maxGlobal: number,
  maxPerHost: number,
): Promise<() => void> {
  signal.throwIfAborted();
  if (canAcquireNetwork(host, maxGlobal, maxPerHost)) {
    activeNetwork++;
    activeByHost.set(host, (activeByHost.get(host) ?? 0) + 1);
  } else {
    await new Promise<void>((resolve, reject) => {
      const waiter: HostWaiter = {
        host,
        maxGlobal,
        maxPerHost,
        resolve,
        reject,
        signal,
        onAbort: () => {
          const idx = networkWaiters.indexOf(waiter);
          if (idx >= 0) networkWaiters.splice(idx, 1);
          reject(
            signal.reason ??
              new DOMException('Download canceled', 'AbortError'),
          );
        },
      };
      networkWaiters.push(waiter);
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeNetwork--;
    const count = (activeByHost.get(host) ?? 1) - 1;
    if (count <= 0) activeByHost.delete(host);
    else activeByHost.set(host, count);
    drainNetworkWaiters();
  };
}

interface InFlightFileJob {
  controller: AbortController;
  subscribers: Set<(delta: number) => void>;
  received: number;
  promise: Promise<void>;
}

const inFlightByCache = new WeakMap<Cache, Map<string, InFlightFileJob>>();

function getInFlightMap(cache: Cache) {
  let map = inFlightByCache.get(cache);
  if (!map) {
    map = new Map();
    inFlightByCache.set(cache, map);
  }
  return map;
}

function pjskMimeType(file: PjskFile) {
  return file.sourceUrl!.endsWith('.asset')
    ? 'application/json'
    : file.url.endsWith('.png')
      ? 'image/png'
      : file.url.endsWith('.webp')
        ? 'image/webp'
        : file.url.endsWith('.mp3')
          ? 'audio/mpeg'
          : file.url.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream';
}

async function fetchAndCachePjskFile(
  cache: Cache,
  file: PjskFile,
  signal: AbortSignal,
  onBytes: (delta: number) => void,
  maxGlobal: number,
  maxPerHost: number,
): Promise<void> {
  signal.throwIfAborted();
  const inFlight = getInFlightMap(cache);
  const key = `${file.url}:${pjskFileSignature(file)}`;
  let job = inFlight.get(key);
  if (!job) {
    const controller = new AbortController();
    const current: InFlightFileJob = {
      controller,
      subscribers: new Set(),
      received: 0,
      promise: Promise.resolve(),
    };
    const host = new URL(file.sourceUrl!).host;
    current.promise = (async () => {
      const releaseSlot = await acquireNetworkSlot(
        host,
        controller.signal,
        maxGlobal,
        maxPerHost,
      );
      try {
        await withMediaLock(
          `onlystory:asset:${file.url}`,
          controller.signal,
          async () => {
            controller.signal.throwIfAborted();
            // Another window or concurrent chapter may have completed it.
            if (await isCachedPjskFileValid(cache, file, verifyPjskFile)) {
              const remaining = Math.max(0, file.bytes - current.received);
              if (remaining > 0) {
                current.received += remaining;
                for (const listener of current.subscribers) listener(remaining);
              }
              return;
            }
            const response = await fetch(file.sourceUrl!, {
              credentials: 'omit',
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(60000),
              ]),
            });
            if (response.status !== 200 || !response.body)
              throw new Error(`Source returned ${response.status}.`);
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let received = 0;
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                controller.signal.throwIfAborted();
                received += value.byteLength;
                current.received = received;
                if (received > file.bytes)
                  throw new Error('The source file changed.');
                chunks.push(value);
                for (const listener of current.subscribers)
                  listener(value.byteLength);
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
            const bytes = new Uint8Array(received);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.length;
            }
            if (!(await verifyPjskFile(bytes, file)))
              throw new Error(
                'The source file changed or failed its checksum.',
              );
            controller.signal.throwIfAborted();
            await cache.put(
              file.url,
              new Response(bytes, {
                headers: {
                  'Content-Type': pjskMimeType(file),
                  'Content-Length': String(bytes.length),
                },
              }),
            );
            recordVerifiedPjskFile(cache, file);
          },
        );
      } finally {
        releaseSlot();
        if (inFlight.get(key) === current) inFlight.delete(key);
      }
    })();
    inFlight.set(key, current);
    void current.promise.catch(() => {});
    job = current;
  }

  const current = job;
  let accounted = 0;
  const listener = (delta: number) => {
    accounted += delta;
    onBytes(delta);
  };
  current.subscribers.add(listener);
  if (current.received > 0) listener(current.received);

  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () =>
        reject(
          signal.reason ?? new DOMException('Download canceled', 'AbortError'),
        );
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      void current.promise.then(
        () => {
          signal.removeEventListener('abort', abort);
          const remaining = Math.max(0, file.bytes - accounted);
          if (remaining > 0) listener(remaining);
          resolve();
        },
        (error) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        },
      );
    });
  } finally {
    current.subscribers.delete(listener);
    if (!current.subscribers.size) current.controller.abort();
  }
}

export async function downloadPjskChapter(
  episode: Episode,
  cache: Cache,
  signal: AbortSignal,
  progress: (value: DownloadProgress) => void,
  options: PjskDownloadOptions = {},
): Promise<string[]> {
  progress({
    bytes: 0,
    total: 0,
    filesDone: 0,
    filesTotal: 0,
    message:
      activeChapters >= PJSK_MAX_CONCURRENT_CHAPTERS
        ? 'Queued for download'
        : 'Preparing download',
  });
  await slot(signal);
  try {
    const recipe = await loadPjskRecipe(episode, signal);
    await hydratePjskVerifiedIndex(cache);
    // The importer uses this moving index to discover models. Playback uses the
    // pinned model references already in the recipe, not the discovery index.
    // Retain recipe.media unchanged so prepared program hashes stay identical.
    const mediaFiles = recipe.media.files.filter(isPjskPlaybackFile);
    const files: File[] = [
      recipe.scenario,
      ...mediaFiles.filter((file) => file.sourceUrl),
      ...(recipe.extraFiles ?? []),
    ];
    for (const file of files) {
      signal.throwIfAborted();
      if (!isPjskSourceFile(file))
        throw new Error('Invalid source in pinned chapter recipe.');
    }
    const state = {
      bytes: 0,
      total: files.reduce((n, f) => n + f.bytes, 0),
      filesDone: 0,
      filesTotal: files.length,
    };
    let lastProgress = 0;
    const publish = (force = false) => {
      if (force || performance.now() - lastProgress > 100) {
        lastProgress = performance.now();
        progress({ ...state });
      }
    };

    const cachedFlags = new Array<boolean>(files.length).fill(false);
    let checkCursor = 0;
    await Promise.all(
      Array.from(
        { length: Math.min(PJSK_CACHE_CHECK_CONCURRENCY, files.length) },
        async () => {
          while (checkCursor < files.length) {
            const idx = checkCursor++;
            signal.throwIfAborted();
            cachedFlags[idx] = await isCachedPjskFileValid(
              cache,
              files[idx],
              verifyPjskFile,
            );
          }
        },
      ),
    );
    const pending: File[] = [];
    for (let i = 0; i < files.length; i++) {
      if (cachedFlags[i]) {
        state.bytes += files[i].bytes;
        state.filesDone++;
      } else {
        pending.push(files[i]);
      }
    }

    const space = await navigator.storage?.estimate?.();
    const needed = pending.reduce((n, f) => n + f.bytes, 0) + 1024 * 1024;
    if (
      space?.quota !== undefined &&
      space.usage !== undefined &&
      space.quota - space.usage < needed
    )
      throw new Error(
        'Not enough browser storage for this chapter. Free some space and retry.',
      );
    signal.throwIfAborted();
    void navigator.storage?.persist?.().catch(() => false);
    publish(true);

    const maxGlobal = Math.max(
      1,
      options.maxConcurrentFiles ?? PJSK_MAX_CONCURRENT_FILES,
    );
    const maxPerHost = Math.max(
      1,
      Math.min(maxGlobal, options.maxPerHost ?? PJSK_PER_HOST_CONCURRENCY),
    );
    const failure = new AbortController();
    const combined = AbortSignal.any([signal, failure.signal]);
    const queue = pending.map((file) => ({
      file,
      host: new URL(file.sourceUrl!).host,
    }));
    const takeNext = () => {
      if (!queue.length) return undefined;
      const idx = queue.findIndex(
        (item) => (activeByHost.get(item.host) ?? 0) < maxPerHost,
      );
      return queue.splice(idx >= 0 ? idx : 0, 1)[0]?.file;
    };
    const worker = async () => {
      for (;;) {
        const file = takeNext();
        if (!file) break;
        combined.throwIfAborted();
        try {
          await fetchAndCachePjskFile(
            cache,
            file,
            combined,
            (delta) => {
              state.bytes += delta;
              publish();
            },
            maxGlobal,
            maxPerHost,
          );
          state.filesDone++;
          publish(true);
        } catch (error) {
          if (combined.aborted) throw error;
          const reason =
            error instanceof Error ? error.message : 'Network request failed.';
          const problem = new Error(
            `PJSK download failed: ${reason} Retry to reuse saved files.`,
          );
          failure.abort(problem);
          throw problem;
        }
      }
    };
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(maxGlobal, pending.length) }, worker),
    );
    signal.throwIfAborted();
    if (failure.signal.aborted) throw failure.signal.reason;
    for (const result of results)
      if (result.status === 'rejected') throw result.reason;

    const putGenerated = async (url: string, value: unknown) => {
      signal.throwIfAborted();
      const bytes = encode(value);
      if ((await hash(bytes)) !== expectedHash(url))
        throw new Error(
          'Prepared chapter differs from the reviewed recipe. The app needs an updated recipe.',
        );
      await cache.put(
        url,
        new Response(bytes, {
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(bytes.length),
          },
        }),
      );
    };
    await Promise.all(
      recipe.models.map(async (model) => {
        const original = await (await cache.match(model.original))?.json();
        await putGenerated(model.target, rewriteModel(original, model, recipe));
      }),
    );
    const original = await (await cache.match(recipe.scenario.url))?.json();
    const { program, text } = compileChapter(original, recipe);
    await Promise.all([
      putGenerated(recipe.program.url, program),
      putGenerated(recipe.text.url, text),
    ]);
    await flushPjskVerifiedIndex(cache);
    signal.throwIfAborted();
    return [
      ...new Set([
        recipe.scenario.url,
        ...mediaFiles.map((f) => f.url),
        ...(recipe.extraFiles ?? []).map((f) => f.url),
        recipe.text.url,
        recipe.program.url,
      ]),
    ];
  } finally {
    void flushPjskVerifiedIndex(cache);
    release();
  }
}
