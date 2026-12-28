import { cutsceneFiles, cutsceneUrl } from '../../playback/ba/cutscene';
import type { BaAssetPlan } from '../ba-live';
import { sha256 } from './output-cache.mjs';

// Keep render files out of catalog matching and native network transfers.
// The movie converter must decode a video stream before installation commits.
export async function addCutsceneRenders(
  plan: BaAssetPlan,
  episodeId: string,
  rows: Record<string, unknown>[],
  files: File[],
  folder: boolean,
  signal: AbortSignal,
) {
  const supplements = new Map<number, File>();
  if (!files.length) return supplements;
  const expected = cutsceneFiles(rows);
  if (!expected.size && folder) return supplements;
  for (const file of files) {
    const path = expected.get(file.name);
    if (!path) {
      if (folder) continue;
      throw Error('Unexpected cutscene file: ' + file.name);
    }
    const url = cutsceneUrl(episodeId, path);
    // FFmpeg also recognizes still images and audio by content. Do not
    // accept a renamed image or an audio-only file as a rendered scene.
    if (!url || (await file.slice(4, 8).text()) !== 'ftyp')
      throw Error('Invalid MP4 cutscene: ' + file.name);
    if (plan.assets.cutscenes?.[path])
      throw Error('Select only one cutscene named ' + file.name);
    signal.throwIfAborted();
    const input = plan.inputs.length;
    const hash = await sha256(new Uint8Array(await file.arrayBuffer()));
    signal.throwIfAborted();
    plan.inputs.push({
      id: input,
      role: 'video',
      filename: file.name,
      path: path + '.mp4',
      url: 'local://' + path + '.mp4',
      bytes: file.size,
      crc: '0',
      sha256: hash,
    });
    supplements.set(input, file);
    plan.outputs.push({ kind: 'video', input, url });
    plan.assets.cutscenes ??= {};
    plan.assets.cutscenes[path] = { supported: true, url };
  }
  return supplements;
}

// TimelineCaptionController clips in ScCutScene_52000_01_01_Original.
// Both regions use these contiguous boundaries, in 30 fps frames. The
// director starts the first nested playable at zero, with no time offset.
const boundaries = [7, 147, 253, 470, 756, 953, 1100, 1262, 1343, 1418];
export const captionKeys = boundaries
  .slice(1)
  .map((_, i) => 'ScCutScene_52000_01_01_Original_00' + (i + 1));
export function timelineCaptions(
  localize: (key: string) => string,
  english: (key: string) => string | undefined,
) {
  return captionKeys.flatMap((key, i) => {
    const ja = localize(key);
    return ja
      ? [
          {
            start: boundaries[i] / 30,
            end: boundaries[i + 1] / 30,
            ja,
            en: english(key),
          },
        ]
      : [];
  });
}
