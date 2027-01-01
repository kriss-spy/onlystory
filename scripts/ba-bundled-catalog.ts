import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import { packBaCatalog } from '../src/ba-catalog-assets.ts';
import type { Episode } from '../src/model.ts';
import catalog from '../src/downloads/ba/catalog.json' with { type: 'json' };

// A clean build has no private imports. The pinned download recipes contain
// the same episode metadata, including the URLs used by older installations.
// Fill gaps in memory so partial local imports remain authoritative on disk.
export function baBundledCatalog({ pinnedOnly = false } = {}): Plugin {
  return {
    name: 'onlystory-ba-bundled-catalog',
    enforce: 'pre',
    load(id) {
      if (!id.endsWith('/src/generated/ba-stories.json')) return;
      // APKs must use pinned revisions even on machines with private imports.
      const episodes: Episode[] = pinnedOnly
        ? []
        : JSON.parse(readFileSync(id, 'utf8'));
      const known = new Set(episodes.map((episode) => episode.id));
      for (const entry of catalog) {
        if (known.has(entry.id)) continue;
        const file = new URL(
          '../src/downloads/ba/recipes/' + entry.recipe,
          import.meta.url,
        );
        const bytes = readFileSync(file);
        if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
          throw Error('Invalid Blue Archive recipe: ' + entry.recipe);
        const { episode } = JSON.parse(gunzipSync(bytes).toString('utf8'));
        if (episode?.id !== entry.id)
          throw Error('Mismatched Blue Archive episode: ' + entry.recipe);
        episodes.push(episode);
      }
      return JSON.stringify(packBaCatalog(episodes));
    },
  };
}
