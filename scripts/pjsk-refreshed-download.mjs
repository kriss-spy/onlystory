import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { sha256 } from './pjsk-scenario.mjs';
import {
  compilePjskEpisode,
  compilePjskDownloadText,
} from './pjsk-program.mjs';

const address = (value) =>
  `/private/pjsk/assets/${sha256(JSON.stringify(value))}.json`;

export function readPinnedRecipe(item, sourceHash) {
  const id = item.episode.id;
  const bytes = readFileSync('src/downloads/pjsk-recipes/' + item.recipe);
  assert.equal(bytes.length, item.bytes, id);
  assert.equal(sha256(bytes), item.sha256, id);
  const recipe = JSON.parse(gunzipSync(bytes));
  assert.equal(recipe.entry.id, id);
  assert.equal(recipe.scenario.sha256, sourceHash, id);
  return recipe;
}

// The installed archive may still have the earlier media. Only carry a
// reviewed refresh forward when both builds reproduce their pinned outputs.
export function refreshedDownload(item, playback, historical) {
  const { episode, previous } = item;
  const id = episode.id;
  assert.equal(address(historical), previous.program, id);
  assert.equal(
    address(compilePjskDownloadText(historical, previous.program)),
    previous.text,
    id,
  );
  const recipe = readPinnedRecipe(item, historical.sourceHash);
  const program = compilePjskEpisode(playback, recipe.media);
  assert.equal(address(program), recipe.program.url, id);
  assert.equal(recipe.program.url, episode.renderer.payload.url, id);
  assert.equal(
    address(compilePjskDownloadText(program, recipe.program.url)),
    recipe.text.url,
    id,
  );
  assert.equal(recipe.text.url, episode.content.url, id);
  return { recipe, program };
}
