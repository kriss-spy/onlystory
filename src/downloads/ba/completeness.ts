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

export async function verifyBaInstallation(
  cache: Cache,
  episode: Episode,
  files: string[],
  signal?: AbortSignal,
) {
  const content = episode.content!;
  const inventory = new Set(files);
  const read = async (url: string) => {
    if (!inventory.has(url)) incomplete(url);
    const response = await matchMedia(cache, url);
    if (!response?.ok) incomplete(url);
    return response.json();
  };
  const [chapter, scene] = (await Promise.all([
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
  for (const url of inventory) {
    signal?.throwIfAborted();
    if (url === content.url || url === content.sceneUrl) continue;
    const response = await matchMedia(cache, url);
    if (
      !response?.ok ||
      response.headers.get('content-type')?.includes('text/html')
    )
      incomplete(url);
    const size = expected.get(url);
    bytes += size ?? 0;
    if (
      size !== undefined &&
      Number(
        response.headers.get('content-length') ??
          (await response.arrayBuffer()).byteLength,
      ) !== size
    )
      incomplete(url);
  }
  return bytes;
}
