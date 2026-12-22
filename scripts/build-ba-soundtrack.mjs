// Offline build step. Pass a checkout of Millennium-Robotics-Lab/blue-musphere
// (see docs/blue-archive-pipeline.md). No recordings are copied.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { format } from 'prettier';

const tracks = (file) =>
  JSON.parse(readFileSync(resolve(process.argv[2], 'public', file), 'utf8'))
    .tracks;
const library = new Map(tracks('library.json').map((t) => [t.id, t]));
const recordings = {};
// atlas.json contains canonical targets, filtering out aliases. Only library.json
// carries the original file hashes (the atlas substitutes small group numbers).
for (const { id, title, recordingLabel } of tracks('atlas.json')) {
  const hash = library.get(id)?.audioHash;
  if (!/^[a-f0-9]{64}$/.test(hash) || recordings[hash] || !title)
    throw Error(`Missing or ambiguous recording for ${id}`);
  recordings[hash] = [
    id,
    recordingLabel ? `${title} (${recordingLabel})` : title,
  ];
}
// Keep original filenames for clips that live imports rename to bgm_ID.
const sources = JSON.parse(
  readFileSync(
    new URL('../src/downloads/ba/sources.json', import.meta.url),
    'utf8',
  ),
);
const unlisted = {};
for (const { path, sha256, filename } of sources) {
  if (path?.includes('/Audio/BGM/') && !recordings[sha256])
    unlisted[sha256] = filename;
}
writeFileSync(
  new URL('../src/playback/ba/soundtrack.json', import.meta.url),
  await format(JSON.stringify({ recordings, unlisted }), { parser: 'json' }),
);
