import { referenceInput } from './ba/reference-art';
import { Semaphore, pipelineGate, withBaPipelineSlot } from './ba/pipeline';
import recipe from './ba/recipe.json';
import type { DownloadProgress } from './pjsk';
import type { CompilerDiagnostic, Episode } from '../model';
import { loadBaRecipe, type BaRecipe } from './ba-catalog';
import { convertBaMedia, type MediaConversion } from './ba/convert';
import { inspectBaOutputs, type ReusedBaFile } from './ba/output-cache.mjs';
import { waitForOfflinePlayback } from '../pwa';
import { withMediaLock } from '../media-lock';
import { getBaWorkerPool } from './ba/worker-pool';

import {
  downloadBaInputs,
  type BaInput,
  type CatalogTransfer,
} from './ba/transfers';

export { recipe as baRecipe };
export { getBaWorkerPool, resetBaWorkerPool } from './ba/worker-pool';

export { BA_DOWNLOAD_CONCURRENCY } from './ba/transfers';
export { BA_PIPELINE_CHAPTERS } from './ba/pipeline';

export type ImportProgress = DownloadProgress & {
  message?: string;
  fraction?: number;
};

function matches(file: File, input: BaInput) {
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

// Cache positions, never Files. Reordering or replacing same-size originals
// leaves the index valid because we always read from the current selection.
const originalIndexes = new WeakMap<
  File[],
  { sizes: number[]; bySize: Map<number, number[]> }
>();

function indexOriginals(files: File[]) {
  const cached = originalIndexes.get(files);
  if (
    cached?.sizes.length === files.length &&
    cached.sizes.every((size, i) => files[i].size === size)
  )
    return cached.bySize;

  const bySize = new Map<number, number[]>();
  const sizes = files.map((file, i) => {
    const size = file.size;
    const positions = bySize.get(size);
    if (positions) positions.push(i);
    else bySize.set(size, [i]);
    return size;
  });
  originalIndexes.set(files, { sizes, bySize });
  return bySize;
}

function originalFinder(files: File[]) {
  // Skip allocation for small selections. For folders, wait until cache
  // checks finish and all required inputs are matched synchronously.
  let bySize: Map<number, number[]> | undefined;
  return (input: BaInput) => {
    if (files.length < 16) return files.find((file) => matches(file, input));
    bySize ??= indexOriginals(files);
    const positions = bySize.get(input.bytes);
    if (!positions) return;
    for (const i of positions) {
      if (matches(files[i], input)) return files[i];
    }
  };
}

export function selectedOriginals(
  files: File[],
  chapter: BaRecipe = recipe as unknown as BaRecipe,
) {
  const find = originalFinder(files);
  return chapter.inputs.filter(find);
}

const extractChapterGate = new Semaphore(1);

interface ChapterRecipe {
  version: number;
  group: number;
  episode: Episode;
  inputs: BaInput[];
  outputs: unknown[];
  localization?: unknown;
  inlineSource?: unknown;
}
interface PreparedStage {
  recipe: ChapterRecipe;
  inputs: BaInput[];
  unavailableInputs?: Set<number>;
  reusedFiles: ReusedBaFile[];
  files: unknown[];
  transfer: Transferable[];
  total: number;
}
interface Installation {
  installationFiles: string[];
  diagnostics?: CompilerDiagnostic[];
}

function prepareLocalInputs(
  inputs: BaInput[],
  find: (input: BaInput) => File | undefined,
) {
  const files: File[] = [];
  const unavailableInputs = new Set<number>();
  for (const input of inputs) {
    const file = find(input);
    if (!file && referenceInput(input.url)) {
      unavailableInputs.add(input.id);
      continue;
    }
    if (!file || file.size !== input.bytes)
      throw Error(
        'Some original files are missing or have the wrong size. Check the source list.',
      );
    files.push(
      file.name === input.filename ? file : new File([file], input.filename),
    );
  }
  return { files, transfer: [], unavailableInputs };
}

// Both source formats use the same receipt checks, transfer budget, offline
// readiness, extraction lock, and worker. Only source selection differs.
export async function installBaRecipe(
  recipe: ChapterRecipe,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
  source: {
    local?: (input: BaInput) => File | undefined;
    prepare?: CatalogTransfer;
    supplements?: ReadonlyMap<number, File>;
  },
): Promise<Installation> {
  const localLive = !!recipe.inlineSource && !!source.local;
  // Folder imports have no catalog checksums, so identical filenames and
  // lengths cannot establish that the user picked the same original.
  const { requiredInputs: inputs, reusedFiles } = localLive
    ? { requiredInputs: recipe.inputs, reusedFiles: [] }
    : await inspectBaOutputs(recipe);
  const total = inputs.reduce((n, a) => n + a.bytes, 0);
  const estimate =
    typeof navigator !== 'undefined'
      ? await navigator.storage?.estimate?.()
      : undefined;
  if (estimate?.quota && estimate.quota - (estimate.usage ?? 0) < total * 2)
    throw Error(
      'Not enough storage to import this chapter. Free some space and try again.',
    );
  signal.throwIfAborted();
  const prepared = source.local
    ? prepareLocalInputs(inputs, source.local)
    : await downloadBaInputs(
        inputs,
        source.prepare,
        signal,
        report,
        source.supplements,
      );
  return commitStage(
    { recipe, inputs, reusedFiles, total, ...prepared },
    signal,
    report,
  );
}

async function extractStage(
  stage: PreparedStage,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
): Promise<Installation> {
  const {
    recipe: chapterRecipe,
    inputs,
    reusedFiles,
    files,
    transfer,
    total,
  } = stage;
  signal.throwIfAborted();
  report({
    bytes: total,
    total,
    filesDone: 0,
    filesTotal: inputs.length,
    fraction: 0.6,
    message: 'Checking original files',
  });
  const pool = getBaWorkerPool();
  return pool.runChapter<Installation>(
    {
      recipe: chapterRecipe,
      files,
      preverifiedReused: reusedFiles,
      unavailableInputs: stage.unavailableInputs,
    },
    transfer,
    {
      onProgress: (data) =>
        report({
          bytes: total,
          total,
          fraction: chapterRecipe.inlineSource
            ? 0.65 + (0.3 * data.done) / Math.max(1, data.total)
            : data.message === 'Decoding original English story database'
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
      pipelineGate.busy || extractChapterGate.busy
        ? 'Queued for import'
        : 'Preparing story',
  });
  // Keep the slot until extraction finishes. Otherwise a collection can retain
  // every chapter's original files at 60% while a single worker commits them.
  return withBaPipelineSlot(signal, async () => {
    const recipe = await loadBaRecipe(episode, signal);
    const result = await installBaRecipe(recipe, signal, report, {
      local: files ? originalFinder(files) : undefined,
    });
    return result.installationFiles;
  });
}

async function commitStage(
  stage: PreparedStage,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
) {
  // Offline setup can overlap downloads. Never hold the extraction lock
  // while waiting for the page to be able to read installed media.
  if (import.meta.env.PROD && !navigator.serviceWorker?.controller) {
    report({
      bytes: stage.total,
      total: stage.total,
      filesDone: stage.inputs.length,
      filesTotal: stage.inputs.length,
      fraction: 0.6,
      message: 'Preparing the app for offline use…',
    });
    await waitForOfflinePlayback(signal);
  }
  // Stage 2: extract & commit using persistent worker pool under media lock.
  const waitedForExtract = extractChapterGate.busy;
  report({
    bytes: stage.total,
    total: stage.total,
    filesDone: stage.inputs.length,
    filesTotal: stage.inputs.length,
    fraction: 0.6,
    message: waitedForExtract
      ? 'Waiting for another story to finish importing'
      : 'Waiting for library access',
  });
  const releaseExtract = await extractChapterGate.acquire(signal);
  try {
    return await withMediaLock('onlystory:ba-import', signal, async () => {
      if (
        waitedForExtract &&
        !stage.recipe.inlineSource &&
        stage.reusedFiles.length < stage.recipe.outputs.length
      ) {
        report({
          bytes: stage.total,
          total: stage.total,
          filesDone: stage.inputs.length,
          filesTotal: stage.inputs.length,
          fraction: 0.6,
          message: 'Checking shared media',
        });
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
