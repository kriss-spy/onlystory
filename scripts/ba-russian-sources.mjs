// Regenerate after reviewing an additional JP snapshot against the fan pack.
// Only hashes and missing speaker lookup keys belong in the application.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { openBaSnapshot } from './inspect-ba.mjs';
import { compileStory } from './ba-story.mjs';
import { scriptNameHash } from './ba-script-name.mjs';
import { russianSourceHash } from '../src/playback/ba/russian-source.ts';
import library from './ba-library.json' with { type: 'json' };
import pack from '../desktop/ba-russian.json' with { type: 'json' };

const bytes = readFileSync('release/Onlystory-BA-ru-' + pack.version + '.zip');
const check = process.argv.includes('--check');
const reader = check
  ? await (await import('../src/playback/ba/russian.ts')).openRussianPack(bytes)
  : null;
if (createHash('sha256').update(bytes).digest('hex') !== pack.sha256)
  throw Error('Unexpected Russian translation');
const files = unzipSync(bytes);
const read = (key) =>
  JSON.parse(strFromU8(files['onlystory-ru-translation/ru/' + key + '.json']));
const { groups, names } = read('index');
const main = library.filter((e) => e.category === 'Main story');
if (
  groups.length !== main.length ||
  main.some((e) => !groups.includes(e.group))
)
  throw Error('Main story groups differ');
const gl = await openBaSnapshot('gl');
const english = new Map(
  gl.rows('ScenarioCharacterName').map((c) => [c.CharacterName, c.NameEN]),
);
gl.db.close();
const hashes = {},
  aliases = {};
for (const args of [
  [],
  [
    'ee07f818e61987eaa0f930d3a7bc802f2b622409d5c794cd335d4bd65977ef05',
    '1b8164dc433b73243d2b55dc1909a86f41b94f4efd0607816c08f74e1ea73d10',
  ],
]) {
  const { db, rows, schema, decodeRow } = await openBaSnapshot('jp', ...args);
  const chars = { DataList: rows('ScenarioCharacterName') };
  const sources = new Map(groups.map((g) => [g, []]));
  const query = db.prepare(
    'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY GroupId,rowid',
  );
  while (query.step()) {
    const [g, blob] = query.get();
    if (!sources.has(g)) continue;
    const row = decodeRow(blob, 'ScenarioScriptExcel', schema);
    if (!row.TeenMode) sources.get(g).push(row);
  }
  query.free();
  db.close();
  for (const [group, content] of sources) {
    const chapter = compileStory({ GroupId: group, content }, chars, {
      tolerant: true,
    });
    const hash = await russianSourceHash(chapter.nodes);
    if (reader) {
      const candidate = { ...chapter, game: 'ba' };
      const program = {};
      if (
        !(await reader.apply(candidate, program)) ||
        (await russianSourceHash(candidate.nodes)) !== hash
      )
        throw Error('Russian overlay mismatch ' + group);
      for (const n of candidate.nodes) {
        if (
          (n.text.ja.trim() && n.kind === 'text' && !n.text.ru?.trim()) ||
          n.choices?.some((c) => !c.label.ru.trim()) ||
          (n.speaker && !n.speakerLocales.ru.trim())
        )
          throw Error('Incomplete translation ' + n.id);
      }
    }
    const list = (hashes[group] ??= []);
    if (!list.includes(hash)) list.push(hash);
    const translated = read(group).rows;
    for (const n of chapter.nodes) {
      if (!n.source) continue;
      const text = translated[n.source.row] ?? '';
      if (n.text.ja.trim() && n.kind === 'text' && !text.trim())
        throw Error('Missing text ' + n.id);
      const choices = Array.from(
        text.matchAll(/^\[n?s(\d*)\](.+)$/gm),
        (m) => 's' + Number(m[1]),
      );
      if (choices.join() !== (n.choices ?? []).map((c) => c.id).join())
        throw Error('Choice mismatch ' + n.id);
      if (!n.speaker || names[n.speaker]) continue;
      const key = content[n.source.row].ScriptKr.split('\n')
        .map((l) => l.split(';'))
        .filter((a) =>
          a[0].toLowerCase() === '#na'
            ? a.length >= 3
            : /^[1-5]$/.test(a[0]) && a.length >= 4,
        )
        .at(-1)?.[1];
      const alias = english.get(scriptNameHash(key));
      if (!names[alias] || (aliases[n.speaker] && aliases[n.speaker] !== alias))
        throw Error(
          'Missing or ambiguous speaker ' +
            n.id +
            ' ' +
            n.speaker +
            ' ' +
            alias,
        );
      aliases[n.speaker] = alias;
    }
  }
}
const path = 'src/playback/ba/russian-sources.json';
if (check) {
  if (
    JSON.stringify(JSON.parse(readFileSync(path))) !==
    JSON.stringify({ hashes, aliases })
  )
    throw Error('Russian source manifest is stale');
  console.log(
    'Verified',
    groups.length,
    'main story groups on both JP snapshots.',
  );
} else writeFileSync(path, JSON.stringify({ hashes, aliases }, null, 2) + '\n');
