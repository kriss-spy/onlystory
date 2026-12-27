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
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      incomplete('invalid media inventory');
    urls.add(file.url);
  }
  const requireFile = (url: string) => {
    if (!urls.has(url)) incomplete(url || 'missing media reference');
  };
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

export async function verifyBaInstallation(
  cache: Cache,
  episode: Episode,
  files: string[],
  signal?: AbortSignal,
  // Only the sequential startup scan shares successful checks across chapters.
  startupSizes?: Map<string, number>,
) {
  signal?.throwIfAborted();
  const content = episode.content!;
  const inventory = new Set(files);
  const read = async (url: string) => {
    if (!inventory.has(url)) incomplete(url);
    const response = await matchMedia(cache, url);
    if (!response?.ok) incomplete(url);
    return response.json();
  };
  const [chapter, scene] = (await readBatch([
    read(content.url),
    read(content.sceneUrl!),
  ])) as [
    {
      id: string;
      version: number;
      nodes: { id: string; voice?: string; video?: string }[];
    },
    BaProgram & { localImport?: boolean },
  ];
  signal?.throwIfAborted();
  if (
    chapter.version !== 1 ||
    chapter.id !== episode.id ||
    scene.version !== 1 ||
    scene.id !== episode.id ||
    !Array.isArray(chapter.nodes) ||
    !chapter.nodes.length ||
    !Array.isArray(scene.steps) ||
    scene.steps.length !== chapter.nodes.length ||
    scene.steps.some((step, i) => step.id !== chapter.nodes[i].id)
  )
    incomplete('story and scene do not match');
  const urls = assertBaAssets(scene.assets);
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
    ].find((d) =>
      [
        'missing-media-output',
        'missing-input-file',
        'asset-download-failed',
        'missing-character-model',
        'missing-bgm',
        'missing-bgname',
      ].includes(d.code),
    );
    if (failure) incomplete(failure.detail);
  }
  const expected = new Map(
    scene.assets.files.map((file) => [file.url, file.bytes]),
  );
  for (const url of [...episode.assets, ...expected.keys()])
    if (!inventory.has(url)) incomplete(url);
  let bytes = 0;
  const pending: string[] = [];
  for (const url of inventory) {
    if (url === content.url || url === content.sceneUrl) continue;
    const size = expected.get(url);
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
      const size = expected.get(url);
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
