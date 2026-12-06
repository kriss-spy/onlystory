import recipe from './ba/recipe.json';
import type { DownloadProgress } from './pjsk';
import type { Episode } from '../model';
import { loadBaRecipe, type BaOriginal, type BaRecipe } from './ba-catalog';
import { convertBaMedia, type MediaConversion } from './ba/convert';
import { inspectBaOutputs, type ReusedBaFile } from './ba/output-cache.mjs';
import { withMediaLock } from '../media-lock';
import { getBaWorkerPool } from './ba/worker-pool';

export { recipe as baRecipe };
export { getBaWorkerPool, resetBaWorkerPool } from './ba/worker-pool';

export const BA_DOWNLOAD_CONCURRENCY = 8;
export const BA_PIPELINE_CHAPTERS = 2;

export type ImportProgress = DownloadProgress & {
  message?: string;
  fraction?: number;
};

type PreparedOriginal =
  | {
      kind: 'url';
      id: number;
      filename: string;
      bytes: number;
      sha256: string;
      url: string;
      verified: true;
    }
  | {
      kind: 'bytes';
      id: number;
      filename: string;
      bytes: number;
      sha256?: string;
      buffer: Uint8Array<ArrayBuffer>;
      verified: boolean;
      shared?: boolean;
    }
  | {
      kind: 'file';
      id: number;
      filename: string;
      bytes: number;
      file: File;
    };

function matches(file: File, input: BaOriginal) {
  return (
    file.size === input.bytes &&
    [
      input.filename,
      decodeURIComponent(new URL(input.url).pathname.split('/').at(-1)!),
    ].some(
      (name) =>
        name === file.name ||
        name === file.name.replace(/ \(\d+\)(?=\.[^.]+$)/, ''),
    )
  );
}

export function selectedOriginals(
  files: File[],
  chapter: BaRecipe = recipe as unknown as BaRecipe,
) {
  return chapter.inputs.filter((a) => files.some((f) => matches(f, a)));
}

class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get busy() {
    return this.active >= this.limit;
  }
  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
    } else {
      await new Promise<void>((resolve, reject) => {
        const next = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          const index = this.waiting.indexOf(next);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(
            signal.reason ?? new DOMException('Import canceled', 'AbortError'),
          );
        };
        this.waiting.push(next);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    };
  }
}

const downloadChapterGate = new Semaphore(BA_PIPELINE_CHAPTERS);
const extractChapterGate = new Semaphore(1);
const desktopFetchGate = new Semaphore(BA_DOWNLOAD_CONCURRENCY);

interface InFlightOriginal {
  promise: Promise<PreparedOriginal>;
  subscribers: number;
  shared: boolean;
}
const inFlightOriginals = new Map<number, InFlightOriginal>();
let activeDesktopChapters = 0;

async function fetchDesktopOriginal(
  input: BaOriginal,
  signal: AbortSignal,
): Promise<PreparedOriginal> {
  const desktop = window.onlystoryDesktop;
  if (!desktop) throw Error('Choose the original files to import this story.');
  signal.throwIfAborted();
  let entry = inFlightOriginals.get(input.id);
  if (entry) {
    entry.subscribers++;
    entry.shared = true;
  } else {
    const current: InFlightOriginal = {
      subscribers: 1,
      shared: false,
      promise: Promise.resolve(null as unknown as PreparedOriginal),
    };
    current.promise = (async () => {
      const release = await desktopFetchGate.acquire(
        new AbortController().signal,
      );
      try {
        if (desktop.prepareOriginal) {
          const prepared = await desktop.prepareOriginal(input.id);
          if (prepared.kind === 'url') {
            return {
              kind: 'url' as const,
              id: input.id,
              filename: input.filename,
              bytes: prepared.bytes,
              sha256: prepared.sha256,
              url: prepared.url,
              verified: true as const,
            };
          }
          const buffer =
            prepared.bytes instanceof Uint8Array
              ? prepared.bytes
              : new Uint8Array(prepared.bytes);
          return {
            kind: 'bytes' as const,
            id: input.id,
            filename: input.filename,
            bytes: buffer.byteLength,
            sha256: prepared.sha256,
            buffer,
            verified: true,
            shared: current.shared,
          };
        }
        const raw = await desktop.readOriginal(input.id);
        const buffer =
          raw instanceof Uint8Array
            ? (raw as Uint8Array<ArrayBuffer>)
            : new Uint8Array(raw as ArrayBuffer);
        return {
          kind: 'bytes' as const,
          id: input.id,
          filename: input.filename,
          bytes: buffer.byteLength,
          buffer,
          verified: false,
          shared: current.shared,
        };
      } finally {
        release();
        if (inFlightOriginals.get(input.id) === current)
          inFlightOriginals.delete(input.id);
      }
    })();
    inFlightOriginals.set(input.id, current);
    entry = current;
  }
  try {
    const result = await new Promise<PreparedOriginal>((resolve, reject) => {
      const onAbort = () =>
        reject(
          signal.reason ?? new DOMException('Import canceled', 'AbortError'),
        );
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      void entry!.promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(
            value.kind === 'bytes' && entry!.shared
              ? { ...value, shared: true }
              : value,
          );
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
    return result;
  } finally {
    entry.subscribers--;
  }
}

async function originals(
  _recipe: BaRecipe,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
  inputs: BaOriginal[],
): Promise<PreparedOriginal[]> {
  const desktop = window.onlystoryDesktop;
  if (!desktop) throw Error('Choose the original files to import this story.');
  if (!inputs.length) return [];
  activeDesktopChapters++;
  const results: PreparedOriginal[] = [];
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const total = inputs.reduce((n, a) => n + a.bytes, 0);
  let next = 0;
  let bytes = 0;
  const maybeCancelDesktop = () => {
    if (activeDesktopChapters <= 1) void desktop.cancelDownloads();
  };
  const abort = () => {
    maybeCancelDesktop();
  };
  combined.addEventListener('abort', abort, { once: true });
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(BA_DOWNLOAD_CONCURRENCY, inputs.length) },
        async () => {
          while (next < inputs.length) {
            combined.throwIfAborted();
            const input = inputs[next++];
            const prepared = await fetchDesktopOriginal(input, combined);
            combined.throwIfAborted();
            results.push(prepared);
            bytes += input.bytes;
            report({
              bytes,
              total,
              fraction: total ? (0.6 * bytes) / total : 0,
              filesDone: results.length,
              filesTotal: inputs.length,
              message: `Downloading original files`,
            });
          }
        },
      ),
    );
    return results;
  } catch (error) {
    stop.abort();
    if (activeDesktopChapters <= 1) await desktop.cancelDownloads();
    throw error;
  } finally {
    combined.removeEventListener('abort', abort);
    activeDesktopChapters--;
  }
}

async function ensureOfflineShellReady(signal: AbortSignal) {
  if (!import.meta.env.PROD) return;
  if (!('serviceWorker' in navigator))
    throw Error('This browser cannot prepare offline playback.');
  await new Promise<void>((resolve, reject) => {
    const end = (error?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      navigator.serviceWorker.removeEventListener('controllerchange', ready);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => {
      if (navigator.serviceWorker.controller) end();
    };
    const abort = () => end(new DOMException('Import canceled', 'AbortError'));
    const timer = setTimeout(
      () =>
        end(
          Error(
            'Offline playback could not be prepared. Check available storage, then reload and retry.',
          ),
        ),
      30000,
    );
    signal.addEventListener('abort', abort, { once: true });
    navigator.serviceWorker.addEventListener('controllerchange', ready);
    ready();
  });
}

function buildWorkerFiles(
  inputs: BaOriginal[],
  prepared: PreparedOriginal[],
): { files: unknown[]; transfer: Transferable[] } {
  const files: unknown[] = [];
  const transfer: Transferable[] = [];
  for (const input of inputs) {
    const item = prepared.find((entry) => entry.id === input.id);
    if (!item)
      throw Error(
        'Some original files are missing or have the wrong size. Check the source list.',
      );
    if (item.kind === 'url') {
      files.push({
        id: input.id,
        filename: input.filename,
        bytes: item.bytes,
        sha256: item.sha256,
        url: item.url,
        verified: true,
      });
    } else if (item.kind === 'bytes') {
      const buffer = item.shared ? item.buffer.slice() : item.buffer;
      files.push({
        id: input.id,
        filename: input.filename,
        bytes: buffer.byteLength,
        sha256: item.sha256,
        buffer,
        verified: item.verified,
      });
      transfer.push(buffer.buffer);
    } else {
      files.push(
        item.file.name === input.filename
          ? item.file
          : new File([item.file], input.filename),
      );
    }
  }
  return { files, transfer };
}

interface PreparedStage {
  recipe: BaRecipe;
  inputs: BaOriginal[];
  reusedFiles: ReusedBaFile[];
  prepared: PreparedOriginal[];
  total: number;
}

async function prepareStage(
  episode: Episode,
  files: File[] | undefined,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
): Promise<PreparedStage> {
  const chapterRecipe = await loadBaRecipe(episode, signal);
  const { requiredInputs: inputs, reusedFiles } =
    await inspectBaOutputs(chapterRecipe);
  const total = inputs.reduce((n, a) => n + a.bytes, 0);
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota && estimate.quota - (estimate.usage ?? 0) < total * 2)
    throw Error(
      'Not enough storage to import this chapter. Free some space and try again.',
    );
  let prepared: PreparedOriginal[];
  if (files) {
    prepared = inputs.map((input) => {
      const match = files.find((file) => matches(file, input));
      if (!match)
        throw Error(
          'Some original files are missing or have the wrong size. Check the source list.',
        );
      return {
        kind: 'file' as const,
        id: input.id,
        filename: input.filename,
        bytes: input.bytes,
        file: match,
      };
    });
  } else {
    prepared = await originals(chapterRecipe, signal, report, inputs);
    signal.throwIfAborted();
    if (
      inputs.some(
        (input) =>
          !prepared.some(
            (entry) => entry.id === input.id && entry.bytes === input.bytes,
          ),
      )
    )
      throw Error(
        'Some original files are missing or have the wrong size. Check the source list.',
      );
  }
  return { recipe: chapterRecipe, inputs, reusedFiles, prepared, total };
}

async function extractStage(
  stage: PreparedStage,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
): Promise<string[]> {
  const { recipe: chapterRecipe, inputs, reusedFiles, prepared, total } = stage;
  await ensureOfflineShellReady(signal);
  signal.throwIfAborted();
  report({
    bytes: total,
    total,
    filesDone: 0,
    filesTotal: inputs.length,
    fraction: 0.6,
    message: 'Checking original files',
  });
  const { files: workerFiles, transfer } = buildWorkerFiles(inputs, prepared);
  const pool = getBaWorkerPool();
  const result = await pool.runChapter<{ installationFiles: string[] }>(
    {
      recipe: chapterRecipe,
      files: workerFiles,
      preverifiedReused: reusedFiles,
    },
    transfer,
    {
      onProgress: (data) =>
        report({
          bytes: total,
          total,
          fraction:
            data.message === 'Decoding original English story database'
              ? 0.94 + (0.04 * data.done) / Math.max(1, data.total)
              : data.message === 'Decoding original story database'
                ? 0.9 +
                  ((chapterRecipe.localization ? 0.04 : 0.08) * data.done) /
                    Math.max(1, data.total)
                : data.message === 'Importing story media'
                  ? 0.65 + (0.25 * data.done) / Math.max(1, data.total)
                  : 0.6 + (0.05 * data.done) / Math.max(1, data.total),
          filesDone: data.done,
          filesTotal: data.total,
          message: data.message,
        }),
      onConvert: (conversion) =>
        convertBaMedia(conversion as MediaConversion, signal),
    },
    signal,
  );
  return result.installationFiles;
}

export async function importBaChapter(
  episode: Episode,
  files: File[] | undefined,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
): Promise<string[]> {
  report({
    bytes: 0,
    total: 0,
    filesDone: 0,
    filesTotal: 0,
    message:
      downloadChapterGate.busy || extractChapterGate.busy
        ? 'Queued for import'
        : 'Preparing story',
  });
  // Stage 1: prepare recipe and download originals (pipelined ahead of extraction).
  let stage: PreparedStage;
  const releaseDownload = await downloadChapterGate.acquire(signal);
  try {
    stage = await prepareStage(episode, files, signal, report);
  } finally {
    releaseDownload();
  }
  // Stage 2: extract & commit using persistent worker pool under media lock.
  const waitedForExtract = extractChapterGate.busy;
  const releaseExtract = await extractChapterGate.acquire(signal);
  try {
    return await withMediaLock('onlystory:ba-import', signal, async () => {
      if (
        waitedForExtract &&
        stage.reusedFiles.length < stage.recipe.outputs.length
      ) {
        const refreshed = await inspectBaOutputs(
          stage.recipe,
          stage.reusedFiles,
        );
        stage = { ...stage, reusedFiles: refreshed.reusedFiles };
      }
      return extractStage(stage, signal, report);
    });
  } finally {
    releaseExtract();
  }
}
