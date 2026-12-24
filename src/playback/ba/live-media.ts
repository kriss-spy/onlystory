import type { BaAssets } from './types';

// Live plans describe requested files. Only the installation inventory proves
// which optional assets made it through the tolerant importer.
export function reconcileLiveAudio(assets: BaAssets) {
  const available = new Set(assets.files.map((file) => file.url));
  for (const [id, track] of Object.entries(assets.music))
    if (!available.has(track.url)) delete assets.music[id];
  for (const entries of [assets.sounds, assets.voices])
    for (const [name, url] of Object.entries(entries))
      if (!available.has(url)) delete entries[name];
  return available;
}
