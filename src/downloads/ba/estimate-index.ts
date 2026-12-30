import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import catalog from './catalog.json' with { type: 'json' };
import prologue from './recipe.json' with { type: 'json' };
import sources from './sources.json' with { type: 'json' };
import { estimateRevision } from './estimate-revision.ts';
import type { BaRecipe } from '../ba-catalog.ts';

// Vite replaces this module with just the estimate index in the client.
const versions: Record<number, string> = {};
const hashes = new Set<string>();
const sizes = sources.map(({ id, sha256, bytes }, index) => {
  // Only use numeric IDs when each identifies a distinct original.
  // Any selection containing an alias takes the full SHA-256 recipe path.
  if (
    id !== index ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    hashes.has(sha256)
  )
    return null;
  hashes.add(sha256);
  return bytes;
});

for (const entry of catalog) {
  const file = new URL('./recipes/' + entry.recipe, import.meta.url);
  const bytes = readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw Error('Invalid Blue Archive recipe: ' + entry.recipe);
  const recipe: BaRecipe = JSON.parse(gunzipSync(bytes).toString('utf8'));
  if (recipe.episode?.id !== entry.id)
    throw Error('Mismatched Blue Archive episode: ' + entry.recipe);

  // Only publish a version for catalog inputs that match the loader's recipe.
  const pinned = entry.id === prologue.episode.id ? prologue : recipe;
  if (
    entry.bytes !== bytes.length ||
    (pinned !== prologue && pinned.version !== 2) ||
    !pinned.episode.content?.url ||
    !pinned.episode.content.sceneUrl ||
    !Array.isArray(entry.inputs) ||
    new Set(entry.inputs).size !== entry.inputs.length ||
    !Array.isArray(pinned.inputs) ||
    entry.inputs.length !== pinned.inputs.length ||
    !pinned.inputs.every(
      ({ id, sha256, bytes }, i) =>
        id === entry.inputs[i] &&
        sizes[id] &&
        sources[id].sha256 === sha256 &&
        sources[id].bytes === bytes,
    )
  )
    continue;
  versions[entry.group] = estimateRevision(entry, pinned.episode, sizes);
}
export const baEstimateIndex = { versions, sizes };
