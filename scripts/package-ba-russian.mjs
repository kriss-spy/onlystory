// Build a text-only release from the unmodified attachment to Onlystory #32.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { correctedRussianRow } from '../src/playback/ba/russian-corrections.ts';

const version = '1.0.0';
const contributor = '@Guayano420vibe';
const issue = 'https://github.com/kriss-spy/onlystory/issues/32';
const originalHash =
  '11d766f95bcbf58682326394bdda33b8dc3195a95dd7b4c89b6dc2b067429930';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const input = readFileSync('.cache/ba-ru.zip');
if (input.length !== 2045896 || sha256(input) !== originalHash)
  throw Error(
    'Expected the original Russian fan translation ZIP from ' + issue,
  );

const root = 'onlystory-ru-translation/';
const files = unzipSync(input);
const encode = (data) =>
  strToU8(JSON.stringify(data, null, 2).replaceAll('\n', '\r\n'));
const manifest = JSON.parse(strFromU8(files[root + 'manifest.json']));
const track = manifest.tracks.ru;
const changed = [];
for (const [name, entry] of Object.entries(track.files)) {
  const path = root + 'ru/' + name;
  const original = files[path];
  if (original.length !== entry.bytes || sha256(original) !== entry.sha256)
    throw Error('Source manifest mismatch for ' + path);
  if (!/^\d+\.json$/.test(name)) continue;

  const chapter = JSON.parse(strFromU8(original));
  const group = String(chapter.group);
  const start = changed.length;
  for (const [row, text] of Object.entries(chapter.rows)) {
    const correction = correctedRussianRow(group, row, text);
    if (correction === text) continue;
    chapter.rows[row] = correction;
    changed.push(group + ':' + row);
  }
  if (changed.length === start) continue;
  files[path] = encode(chapter);
  entry.bytes = files[path].length;
  entry.sha256 = sha256(files[path]);
}
if (changed.length !== 13) throw Error('Unexpected number of corrected rows');

manifest.version = version;
manifest.source = { contributor, issue, sha256: originalHash };
manifest.corrected_rows = changed;
files[root + 'manifest.json'] = encode(manifest);
const readme = root + 'README.md';
files[readme] = strToU8(
  `# Onlystory Russian fan translation · ${version}

${contributor} contributed the Russian translation of the Blue Archive JP main story in [Onlystory #32](${issue}). This optional text pack includes dialogue, choice labels, speaker names and titles. It requires matching JP chapters. Game media and voices are separate downloads.

Onlystory translated two remaining English lines, corrected a reversed meaning and a typo, and standardized nine occurrences of Hoshino’s surname. The manifest lists all ${changed.length} changed rows and the SHA-256 of the original ZIP.

` + strFromU8(files[readme]),
);

// ZIP stores local date fields. Fix the wall clock and entry order on every host.
const sorted = Object.fromEntries(
  Object.keys(files)
    .sort()
    .map((name) => [name, files[name]]),
);
const archive = zipSync(sorted, { level: 9, mtime: new Date(2000, 0, 1) });
const stem = 'Onlystory-BA-ru-' + version;
const filename = stem + '.zip';
const checksum = sha256(archive) + '  ' + filename + '\n';
mkdirSync('release', { recursive: true });
writeFileSync('release/' + filename, archive);
writeFileSync('release/' + stem + '-SHA256SUMS.txt', checksum);
console.log(archive.length + ' bytes', checksum.trim());
