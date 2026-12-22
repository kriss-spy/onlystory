import soundtrack from './soundtrack.json';
import type { BaAssets } from './types';

const recordings: Record<string, string[]> = soundtrack.recordings;
const unlisted: Record<string, string> = soundtrack.unlisted;

// Scenario cue IDs can be aliases (e.g. 10034 plays Theme_34) or excerpts.
// Resolve the actual file, including live imports that rename tracks to bgm_ID.
export function baRecording(assets: BaAssets, cue: number) {
  const asset = assets.music[cue];
  if (!asset || !cue || cue === 999) return null;
  const hash =
    assets.files?.find((file) => file.url === asset.url)?.sha256 ?? '';
  const entry = Object.hasOwn(recordings, hash) && recordings[hash];
  if (entry) {
    const [id, title] = entry;
    return {
      title,
      url: `https://millennium-robotics-lab.github.io/blue-musphere/#${id}`,
    };
  }

  // Never send an unlisted edit to an unrelated or nonexistent recording.
  const filename = Object.hasOwn(unlisted, hash)
    ? unlisted[hash]
    : asset.url.split('/').at(-1);
  const name = filename?.replace(/\.ogg$/i, '');
  if (name?.startsWith('AMB_')) return null;
  return {
    title:
      name && !/^bgm_\d+$/i.test(name)
        ? name.replaceAll('_', ' ')
        : `BGM ${cue}`,
    url: null,
  };
}
