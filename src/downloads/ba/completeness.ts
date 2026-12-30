import { referenceOutput } from './reference-art';
import { supportsBackgroundEffect } from '../../playback/ba/script-effects';
import { cutsceneUrl } from '../../playback/ba/cutscene';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { canonicalBaScriptLine } from '../../playback/ba/script';
import { matchingBaSourceGap } from '../../playback/ba/source-gaps';
import { decodeBaChapter } from '../../playback/ba/text';
import type { BaAssets, BaProgram } from '../../playback/ba/types';
import type { Episode } from '../../model';
import { matchMedia } from '../../media-storage';

function incomplete(detail: string): never {
  throw Error('Incomplete Blue Archive chapter: ' + detail);
}

// Validate the actual graph of media references, not just the number of
// successful writes. Invisible actors are intentional for some script rows.
export function assertBaAssets(assets: BaAssets) {
  const urls = new Set<string>();
  for (const file of assets.files) {
    if (
      !file.url ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes <= 0 ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      incomplete('invalid media inventory');
    urls.add(file.url);
  }
  const requireFile = (url: string) => {
    if (!urls.has(url)) incomplete(url || 'missing media reference');
  };
  for (const scene of Object.values(assets.cutscenes ?? {}))
    if (scene.supported) requireFile(scene.url);
  for (const track of Object.values(assets.music ?? {})) requireFile(track.url);
  for (const collection of [
    assets.sounds,
    assets.voices,
    assets.emotions,
    assets.effects,
    assets.popups,
    assets.videos,
  ])
    for (const url of Object.values(collection ?? {})) requireFile(url);
  for (const asset of [
    ...Object.values(assets.characters ?? {}),
    ...Object.values(assets.backgrounds ?? {}),
  ]) {
    if ('url' in asset) requireFile(asset.url);
    else if (!('invisible' in asset && asset.invisible)) {
      requireFile(asset.skeleton);
      requireFile(asset.atlas);
      if (!asset.pages.length) incomplete('missing texture pages');
      asset.pages.forEach(requireFile);
    }
  }
  return urls;
}

// Cache reads can't be canceled. Drain each batch before reporting a failure
// so the next chapter (or a repair) never inherits outstanding reads.
async function readBatch<T>(reads: Promise<T>[]) {
  const results = await Promise.allSettled(reads);
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

type Scene = BaProgram & {
  localImport?: boolean;
  omittedReferenceArt?: string[];
};
type Chapter = Pick<Episode, 'id' | 'nodes' | 'entryNodeId'> & {
  version: number;
  format: string;
  coverage?: { sourceRows: number };
};

async function readInstallation(
  cache: Cache,
  episode: Episode,
  files: string[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const content = episode.content;
  if (!content?.sceneUrl) incomplete('missing chapter or scene location');
  const inventory = new Set(files);
  const read = async (url: string) => {
    if (!inventory.has(url)) incomplete(url);
    const response = await matchMedia(cache, url);
    if (!response?.ok) incomplete(url);
    return response.json().catch(() => incomplete('invalid JSON in ' + url));
  };
  const [chapter, scene] = (await readBatch([
    read(content.url),
    read(content.sceneUrl!),
  ])) as [Chapter, Scene];
  signal?.throwIfAborted();
  return { chapter, scene, inventory };
}

const failedTransfers = new Set([
  'missing-media-output',
  'missing-input-file',
  'asset-download-failed',
  'missing-character-model',
  'missing-bgm',
  'missing-bgname',
  'missing-background',
]);

function checkReferences(
  episode: Episode,
  chapter: Chapter,
  scene: Scene,
  inventory: Set<string>,
) {
  if (
    chapter?.version !== 1 ||
    chapter.id !== episode.id ||
    scene?.version !== 1 ||
    scene.id !== episode.id ||
    !Array.isArray(chapter.nodes) ||
    !chapter.nodes.length ||
    !Array.isArray(scene.steps) ||
    scene.steps.length !== chapter.nodes.length ||
    scene.steps.some(
      (step, i) => !step?.id || step.id !== chapter.nodes[i]?.id,
    ) ||
    !Array.isArray(scene.assets?.files)
  )
    incomplete('story and scene do not match');
  const urls = assertBaAssets(scene.assets);
  for (const [path, asset] of Object.entries(scene.assets.cutscenes ?? {}))
    if (asset.supported && asset.url !== cutsceneUrl(episode.id, path))
      incomplete('invalid cutscene location: ' + path);
  for (const node of chapter.nodes) {
    if (node.voice && !urls.has(node.voice)) incomplete(node.voice);
    if (node.video && !urls.has(node.video)) incomplete(node.video);
  }
  if (
    scene.localImport === undefined &&
    episode.dynamicSource?.kind === 'ba-live'
  ) {
    // Releases before strict imports discarded failed outputs, sometimes even
    // removing the original cue from the compiled scene.
    const failure = [
      ...(scene.diagnostics ?? []),
      ...(episode.dynamicSource.diagnostics ?? []),
    ].find((d) => failedTransfers.has(d.code));
    if (failure) incomplete(failure.detail);
  }
  const expected = new Map(scene.assets.files.map((file) => [file.url, file]));
  for (const url of episode.assets) {
    if (inventory.has(url)) continue;
    if (referenceOutput(url) && scene.omittedReferenceArt?.includes(url))
      continue;
    incomplete(url);
  }
  for (const url of expected.keys()) if (!inventory.has(url)) incomplete(url);
  return expected;
}

export async function verifyBaInstallation(
  cache: Cache,
  episode: Episode,
  files: string[],
  signal?: AbortSignal,
  // Only the sequential startup scan shares successful checks across chapters.
  startupSizes?: Map<string, number>,
) {
  const { chapter, scene, inventory } = await readInstallation(
    cache,
    episode,
    files,
    signal,
  );
  const expected = checkReferences(episode, chapter, scene, inventory);
  const content = episode.content!;
  let bytes = 0;
  const pending: string[] = [];
  for (const url of inventory) {
    if (url === content.url || url === content.sceneUrl) continue;
    const size = expected.get(url)?.bytes;
    bytes += size ?? 0;
    if (size !== undefined && startupSizes?.get(url) === size) continue;
    startupSizes?.delete(url);
    pending.push(url);
  }
  const limit = startupSizes ? 8 : 1;
  for (let i = 0; i < pending.length; i += limit) {
    const batch = pending.slice(i, i + limit);
    const responses = await readBatch(
      batch.map((url) => matchMedia(cache, url)),
    );
    // Keep full-body reads serial even when every length header is absent.
    for (const [index, url] of batch.entries()) {
      signal?.throwIfAborted();
      const response = responses[index];
      if (
        !response?.ok ||
        response.headers.get('content-type')?.includes('text/html')
      )
        incomplete(url);
      const size = expected.get(url)?.bytes;
      if (size === undefined) continue;
      const length =
        response.headers.get('content-length') ??
        (await response.arrayBuffer()).byteLength;
      signal?.throwIfAborted();
      if (Number(length) !== size) incomplete(url);
      startupSizes?.set(url, size);
    }
  }
  return bytes;
}

// Check every branch, including command-only rows that run after a choice.
// Declared omissions and supported fallbacks are reported to the reader.
function checkSceneRows(episode: Episode, scene: Scene, sourceRows?: number) {
  const warnings = new Set<string>();
  const diagnostics = [
    ...(scene.diagnostics ?? []),
    ...(episode.dynamicSource?.diagnostics ?? []),
  ];
  const local = scene.localImport || episode.dynamicSource?.kind === 'ba-local';
  // The planner, compiler and row check can all report the same cue.
  const missingSounds = new Set<string>();
  const expressionRows = new Set<number>();
  for (const item of diagnostics) {
    if (item.code === 'unknown-expression' && item.row !== undefined)
      expressionRows.add(item.row);
    if (item.code === 'missing-sound') {
      const sound = /^(?:Missing BA Sound|Unresolved sound): (.+)$/.exec(
        item.detail,
      )?.[1];
      if (sound) {
        if (missingSounds.has(sound)) continue;
        missingSounds.add(sound);
      }
    }
    if (!local && failedTransfers.has(item.code)) incomplete(item.detail);
    warnings.add(item.detail);
  }
  for (const item of scene.warnings ?? []) {
    if (item.expression && expressionRows.has(item.row)) continue;
    warnings.add(
      item.reason ??
        item.behavior ??
        'Unsupported scene cue at row ' + item.row,
    );
  }
  const assets = scene.assets;
  const group = Number(episode.id.split('-').at(-1));
  const seen = new Set<number>();
  for (const [i, step] of scene.steps.entries()) {
    const source = episode.nodes[i].source;
    if (
      !Array.isArray(step.rows) ||
      (step.afterRows !== undefined && !Array.isArray(step.afterRows)) ||
      (source && step.rows.at(-1)?.row !== source.row)
    )
      incomplete('scene rows do not match passage ' + step.id);
    for (const row of [...step.rows, ...(step.afterRows ?? [])]) {
      if (
        !Number.isSafeInteger(row?.row) ||
        row.row < 0 ||
        seen.has(row.row) ||
        (row.GroupId !== undefined && row.GroupId !== group) ||
        typeof row.ScriptKr !== 'string' ||
        typeof row.TextJp !== 'string'
      )
        incomplete('invalid scene row in passage ' + step.id);
      seen.add(row.row);
      const missing = (
        field: string,
        value: string | number,
        optional = false,
      ) => {
        const gap = matchingBaSourceGap(
          assets.sourceGaps,
          group,
          row.row,
          field,
          value,
        );
        if (gap) {
          warnings.add(gap.reason);
          return;
        }
        const message = 'Missing ' + field + ' ' + value + ' at row ' + row.row;
        if (!optional) incomplete(message);
        warnings.add(message);
      };
      if (
        row.BGEffect &&
        !supportsBackgroundEffect(group, row.row, row) &&
        !matchingBaSourceGap(
          assets.sourceGaps,
          group,
          row.row,
          'BGEffect',
          row.BGEffect,
        )
      )
        warnings.add('Unsupported BA background effect: ' + row.BGEffect);
      if (row.BGName && !assets.backgrounds?.[row.BGName])
        missing('BGName', row.BGName);
      if (row.BGMId && row.BGMId !== 999 && !assets.music?.[row.BGMId])
        missing('BGMId', row.BGMId, local);
      if (
        row.Sound &&
        !assets.sounds?.[row.Sound] &&
        !missingSounds.has(row.Sound)
      )
        missing('Sound', row.Sound, true);
      if (row.Transition && !assets.transitions?.[row.Transition])
        missing('Transition', row.Transition, true);
      if (row.PopupFileName && !assets.popups?.[row.PopupFileName])
        missing('popup', row.PopupFileName, true);
      for (const raw of row.ScriptKr.split('\n')) {
        const [cmd, value] = canonicalBaScriptLine(raw).split(';');
        if (/^[1-5]$/.test(cmd) && !assets.characters?.[value])
          missing('Character', value);
        if (
          (cmd === '#video' || cmd === '#videons2') &&
          !assets.videos?.[value]
        )
          missing('movie', value, true);
      }
    }
  }
  if (
    sourceRows !== undefined &&
    (seen.size !== sourceRows || [...seen].some((index) => index >= sourceRows))
  )
    incomplete('scene rows are missing or outside the chapter');
  return [...warnings];
}

function assertMediaLocation(url: string) {
  if (
    typeof url !== 'string' ||
    /[\t\n\r]/.test(url) ||
    !/^\/private\/ba-(?:jp|gl|live)\/(?:\d+|shared)\/media\/[^?#%\\]+$/.test(
      url,
    ) ||
    url.split('/').some((part) => part === '.' || part === '..')
  )
    incomplete('invalid media location: ' + url);
}

// Stream large movies instead of retaining the entire chapter in memory.
async function checkMedia(
  cache: Cache | null,
  file: BaAssets['files'][number],
  signal?: AbortSignal,
  cancellations?: Promise<void>[],
) {
  const { url } = file;
  assertMediaLocation(url);
  const response = cache
    ? await matchMedia(cache, url)
    : await fetch(url, { mode: 'same-origin', redirect: 'error', signal });
  if (
    !response?.ok ||
    !response.body ||
    response.headers.get('content-type')?.includes('text/html')
  ) {
    if (response?.body)
      cancellations?.push(response.body.cancel().catch(() => {}));
    incomplete('missing file: ' + url);
  }
  const reader = response.body.getReader();
  const cancel = () => {
    const canceled = reader.cancel().catch(() => {});
    cancellations?.push(canceled);
  };
  if (!cache && signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const hash = sha256.create();
  let bytes = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > file.bytes) {
        cancel();
        incomplete('wrong file size: ' + url);
      }
      hash.update(chunk.value);
    }
    signal?.throwIfAborted();
    if (bytes !== file.bytes || bytesToHex(hash.digest()) !== file.sha256)
      incomplete('damaged file: ' + url);
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

// Wait for asynchronous cancellation, but a stream's underlying source can
// leave cancel() pending even after the reader has closed and released its lock.
async function drainCancellations(cancellations: Promise<void>[]) {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 100);
    void Promise.allSettled(cancellations).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// Limit each batch to 1 MiB of declared small files or one larger stream.
// A slow failure can then cause at most three speculative requests.
async function checkPreviewMedia(
  files: BaAssets['files'],
  signal?: AbortSignal,
) {
  const stop = new AbortController();
  const checking = signal
    ? AbortSignal.any([signal, stop.signal])
    : stop.signal;
  const cancellations: Promise<void>[] = [];
  const check = async (file: BaAssets['files'][number]) => {
    try {
      checking.throwIfAborted();
      await checkMedia(null, file, checking, cancellations);
    } catch (error) {
      // Preserve the first failure while sibling fetches and reads settle.
      stop.abort(error);
    }
  };
  const smallFileBytes = 256 * 1024;
  let next = 0;
  while (!checking.aborted && next < files.length) {
    const batch = [files[next++]];
    if (batch[0].bytes <= smallFileBytes)
      while (
        batch.length < 4 &&
        next < files.length &&
        files[next].bytes <= smallFileBytes
      )
        batch.push(files[next++]);
    await Promise.all(batch.map(check));
  }
  if (cancellations.length) await drainCancellations(cancellations);
  checking.throwIfAborted();
}

// A preview supplies its already loaded chapter. Installed stories must pass
// against their own cache and receipt, even when network access is available.
export async function verifyBaReader(
  cache: Cache | null,
  episode: Episode,
  files: string[],
  signal?: AbortSignal,
  onWarning?: (warnings: string[]) => void,
): Promise<number> {
  signal?.throwIfAborted();
  const { chapter, scene, inventory } = cache
    ? await readInstallation(cache, episode, files, signal)
    : {
        chapter: {
          version: 1,
          format: 'ba-text-v1',
          id: episode.id,
          nodes: episode.nodes,
          entryNodeId: episode.entryNodeId,
        },
        scene: episode.renderer?.payload as Scene,
        inventory: new Set(episode.assets),
      };
  // Reject invalid locations before starting any requests. checkMedia also
  // checks the actual URL at use because previews share the loaded scene.
  if (!cache && Array.isArray(scene?.assets?.files))
    for (const file of scene.assets.files) {
      assertMediaLocation(file?.url);
      inventory.add(file.url);
    }
  const decoded = decodeBaChapter(chapter, episode);
  // The renderer indexes these maps even when a particular chapter has no
  // entries. Check their shape before dereferencing nested asset metadata.
  const assets = scene?.assets;
  for (const key of [
    'backgrounds',
    'characters',
    'music',
    'sounds',
    'voices',
    'effects',
    'emotions',
    'transitions',
  ] as const) {
    const value = assets?.[key];
    if (!value || typeof value !== 'object' || Array.isArray(value))
      incomplete('missing or invalid asset map: ' + key);
  }
  for (const [id, bg] of Object.entries(assets.backgrounds))
    if (
      typeof bg?.name !== 'string' ||
      (bg.renderer === 'spine'
        ? typeof bg.animation !== 'string' || !Array.isArray(bg.pages)
        : typeof bg.url !== 'string')
    )
      incomplete('invalid background metadata: ' + id);
  for (const [id, actor] of Object.entries(assets.characters))
    if (
      typeof actor?.model !== 'string' ||
      typeof actor.name !== 'string' ||
      (!actor.invisible &&
        (!Array.isArray(actor.pages) ||
          !Array.isArray(actor.expressionNames) ||
          actor.expressionNames.some((name) => typeof name !== 'string')))
    )
      incomplete('invalid character metadata: ' + id);
  const expected = checkReferences(episode, chapter, scene, inventory);
  if (expected.size !== scene.assets.files.length)
    incomplete('duplicate media entries');
  const warnings = checkSceneRows(decoded, scene, chapter.coverage?.sourceRows);
  if (cache) {
    for (const url of inventory) {
      if (
        expected.has(url) ||
        url === episode.content?.url ||
        url === episode.content?.sceneUrl
      )
        continue;
      signal?.throwIfAborted();
      const response = await matchMedia(cache, url);
      if (
        !response?.ok ||
        response.headers.get('content-type')?.includes('text/html')
      )
        incomplete('missing file: ' + url);
    }
    for (const file of expected.values()) {
      signal?.throwIfAborted();
      await checkMedia(cache, file, signal);
    }
  } else await checkPreviewMedia(scene.assets.files, signal);
  signal?.throwIfAborted();
  if (warnings.length) onWarning?.(warnings);
  return scene.assets.files.reduce((total, file) => total + file.bytes, 0);
}
