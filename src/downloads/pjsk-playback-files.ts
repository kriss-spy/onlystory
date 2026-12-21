import type { PjskRecipe } from './pjsk-recipe';
import reviewedRecipe from './pjsk-mmj-01-01.json' with { type: 'json' };

const discoverySource =
  'https://storage.sekai.best/sekai-live2d-assets/live2d/model_list.json';

// Older prepared programs and text retain this import-time discovery descriptor.
// Normalize their runtime inventories without rewriting the hash-pinned bytes.
const discoveryFiles = reviewedRecipe.media.files.filter(
  (file) => file.sourceUrl === discoverySource,
);
const discoveryPaths = new Set(discoveryFiles.map((file) => file.url));

export const isPjskPlaybackAsset = (url: string) => !discoveryPaths.has(url);
export const isPjskPlaybackFile = (file: {
  url: string;
  sourceUrl?: string | null;
}) => file.sourceUrl !== discoverySource && isPjskPlaybackAsset(file.url);

export const pjskDiscoveryBytes = (assets: string[]) =>
  discoveryFiles.reduce(
    (total, file) => total + (assets.includes(file.url) ? file.bytes : 0),
    0,
  );

// Importers use the master tables and directory listings to resolve the final
// dependency URLs. These moving indexes are not inputs to the reader.
export function playbackFiles(recipe: PjskRecipe) {
  const { files, ...media } = recipe.media;
  if (recipe.version === 1)
    return files.filter(
      (file) =>
        isPjskPlaybackFile(file) &&
        !file.sourceUrl?.endsWith('/character2ds.json'),
    );
  const referenced = new Set<string>();
  function visit(value: unknown) {
    if (typeof value === 'string' && value.startsWith('/private/pjsk/'))
      referenced.add(value);
    else if (value && typeof value === 'object')
      Object.values(value).forEach(visit);
  }
  visit(media);
  visit(recipe.models);
  return files.filter((file) => referenced.has(file.url));
}

export const revisionPath = (text: string) =>
  '/private/pjsk/revisions/' + text.split('/').at(-1);

export async function readPjskRevision(cache: Cache, text: string) {
  const entry = await cache.match(revisionPath(text));
  if (!entry) return;
  const pair: { text: string; program: string } = await entry.json();
  const local = /^\/private\/pjsk\/assets\/[a-f0-9]{64}\.json$/;
  if (!local.test(pair?.text) || !local.test(pair?.program))
    throw Error('Invalid chapter media revision.');
  return pair;
}
