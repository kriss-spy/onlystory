import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

// A clean build has no private imports. The pinned download recipes contain
// the same episode metadata, including the URLs used by older installations.
// Fill gaps in memory so partial local imports remain authoritative on disk.
export function baBundledCatalog(): Plugin {
  return {
    name: 'onlystory-ba-bundled-catalog',
    enforce: 'pre',
    async load(id) {
      if (id.endsWith('/scripts/ba-bundled-data.ts')) {
        const { baEstimateIndex } = await import('./ba-bundled-data.ts');
        return `export const baEstimateIndex = ${JSON.stringify(baEstimateIndex)};`;
      }
      if (!id.endsWith('/src/generated/ba-stories.json')) return;
      const { bundledEpisodes } = await import('./ba-bundled-data.ts');
      const episodes: { id: string }[] = JSON.parse(readFileSync(id, 'utf8'));
      const known = new Set(episodes.map((episode) => episode.id));
      for (const episode of bundledEpisodes)
        if (!known.has(episode.id)) episodes.push(episode);
      return JSON.stringify(episodes);
    },
  };
}
