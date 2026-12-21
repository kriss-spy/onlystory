// Prepare alternative pins without replacing working original installations.
// Changes to compiled reader text are tracked explicitly for review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeScenario, sha256 } from './pjsk-scenario.mjs';
import {
  collectPjskCostumes,
  compilePjskEpisode,
  compilePjskDownloadText,
} from './pjsk-program.mjs';

const directory = process.argv[2];
if (!directory)
  throw Error('Provide the folder containing <episode-id>.asset files.');
const catalog = JSON.parse(fs.readFileSync('src/downloads/pjsk-catalog.json'));
const supplements = JSON.parse(
  fs.readFileSync('src/downloads/pjsk-supplemental-models.json'),
);
const audio = JSON.parse(
  fs.readFileSync('src/downloads/pjsk-supplemental-audio.json'),
);
const revisions = {};
const changedText = [];
let checked = 0;
for (const { episode, recipe, sha256: recipeHash } of catalog) {
  if (episode.category !== 'Event') continue;
  const compressed = fs.readFileSync(
    path.join('src/downloads/pjsk-recipes', recipe),
  );
  assert.equal(sha256(compressed), recipeHash, episode.id);
  const chapter = JSON.parse(gunzipSync(compressed));
  const bytes = fs.readFileSync(path.join(directory, episode.id + '.asset'));
  const digest = sha256(bytes);
  checked++;
  if (digest === chapter.scenario.sha256) continue;
  const source = JSON.parse(bytes);
  const { entry, sourceScenarioId } = chapter;
  assert.equal(
    source.ScenarioId,
    sourceScenarioId ?? entry.scenarioId,
    episode.id,
  );
  const scenario = decodeScenario(source, entry.scenarioId, {
    sourceScenarioId,
  });
  scenario.issues = scenario.issues.filter(
    (issue) =>
      !chapter.issueResolutions.some(
        (resolution) =>
          issue.code === 'invalid-media-reference' &&
          resolution.kind === issue.kind &&
          resolution.reference === issue.reference &&
          resolution.locations.includes(issue.at),
      ),
  );
  const models = [];
  for (const [costume, required] of collectPjskCostumes(source)) {
    if (chapter.media.models[costume]) continue;
    const supplement = supplements[costume];
    assert.ok(supplement, costume);
    assert.ok(required.characterIds.has(supplement.model.id));
    for (const group of ['motions', 'expressions'])
      for (const name of required[group])
        assert.ok(supplement.model[group].includes(name), name);
    models.push(costume);
    chapter.media.models[costume] = supplement.model;
    chapter.media.files.push(...supplement.files);
  }
  const additions = audio[episode.id];
  for (const [group, entries] of Object.entries(additions ?? {})) {
    for (const [name, file] of Object.entries(entries)) {
      chapter.media[group][name] = file.url;
      chapter.media.files.push(file);
    }
  }
  const groups = {
    background: 'backgrounds',
    bgm: 'music',
    voice: 'voices',
    'sound-effect': 'sounds',
  };
  for (const { kind, reference } of scenario.dependencies) {
    const group = groups[kind];
    if (group)
      assert.ok(
        chapter.media[group][reference] ||
          chapter.media.videoBackgrounds?.[reference],
        episode.id + ' ' + reference,
      );
  }
  const program = compilePjskEpisode(
    {
      entry,
      scenario,
      report: { sourceIdentity: { sourceSha256: digest } },
    },
    chapter.media,
  );
  const text = compilePjskDownloadText(program, chapter.program.url);
  assert.equal(text.nodes.length, episode.content.count, episode.id);
  assert.ok(
    !text.nodes.slice(1).some((node) => node.id === episode.entryNodeId),
  );
  const textHash = sha256(JSON.stringify(text));
  const changed =
    chapter.text.url !== '/private/pjsk/assets/' + textHash + '.json';
  if (changed) changedText.push(episode.id);
  revisions[episode.id] = {
    bytes: bytes.length,
    sha256: digest,
    program: sha256(JSON.stringify(program)),
    ...(changed ? { text: textHash } : {}),
    ...(models.length ? { models } : {}),
    ...(additions ? { audio: true } : {}),
  };
}
fs.writeFileSync(
  'src/downloads/pjsk-scenario-revisions.json',
  JSON.stringify(revisions, null, 2) + '\n',
);
console.log({ checked, updated: Object.keys(revisions).length, changedText });
