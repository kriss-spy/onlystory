import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import catalog from '../src/downloads/ba/catalog.json' with { type: 'json' };
import prologue from '../src/downloads/ba/recipe.json' with { type: 'json' };
import sources from '../src/downloads/ba/sources.json' with { type: 'json' };
import type { BaRecipe } from '../src/downloads/ba-catalog.ts';
import type { Episode } from '../src/model.ts';

// Vite replaces this module with just the estimate index in the client.
export const bundledEpisodes: Episode[] = [];
const versions: Record<number, string> = {};
const identities = new Map<string, number>();
const inputs = sources.map(({ id, sha256, bytes }, index) => {
  // Intern SHA-256 identities so aliases count once across the selection.
  const identity = identities.get(sha256) ?? id;
  if (
    id !== index ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    sources[identity].bytes !== bytes
  )
    return null;
  identities.set(sha256, identity);
  return [identity, bytes] as const;
});

for (const entry of catalog) {
  const file = new URL(
    '../src/downloads/ba/recipes/' + entry.recipe,
    import.meta.url,
  );
  const bytes = readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw Error('Invalid Blue Archive recipe: ' + entry.recipe);
  const recipe: BaRecipe = JSON.parse(gunzipSync(bytes).toString('utf8'));
  const { episode } = recipe;
  if (episode?.id !== entry.id)
    throw Error('Mismatched Blue Archive episode: ' + entry.recipe);
  bundledEpisodes.push(episode);

  // Only publish a version for catalog inputs that match the loader's recipe.
  const pinned = entry.id === prologue.episode.id ? prologue : recipe;
  if (
    entry.bytes !== bytes.length ||
    (pinned !== prologue && pinned.version !== 2) ||
    !Array.isArray(entry.inputs) ||
    !Array.isArray(pinned.inputs) ||
    entry.inputs.length !== pinned.inputs.length ||
    !pinned.inputs.every(
      ({ id, sha256, bytes }, i) =>
        id === entry.inputs[i] &&
        inputs[id] &&
        sources[id].sha256 === sha256 &&
        sources[id].bytes === bytes,
    )
  )
    continue;
  const base = '/private/ba-jp/' + entry.group + '/';
  const version = pinned.episode.content?.url.split('?v=')[1];
  if (
    version &&
    /^[a-f0-9]{16}$/.test(version) &&
    pinned.episode.content?.url === base + 'chapter.json?v=' + version &&
    pinned.episode.content.sceneUrl === base + 'scenes.json?v=' + version
  )
    versions[entry.group] = version;
}
export const baEstimateIndex = { versions, inputs };
