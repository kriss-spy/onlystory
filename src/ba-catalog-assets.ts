import type { Episode } from './model.ts';

type PackedCatalog = {
  paths: string[];
  episodes: (Omit<Episode, 'assets'> & { assets: number[] })[];
};

export type BaCatalog = PackedCatalog | Episode[];

// Many chapters share the same media. Store each path once in the Vite bundle.
export function packBaCatalog(episodes: Episode[]): PackedCatalog {
  const indices = new Map<string, number>();
  function indexOf(path: string) {
    let index = indices.get(path);
    if (index === undefined) {
      index = indices.size;
      indices.set(path, index);
    }
    return index;
  }
  const packed = episodes.map((episode) => ({
    ...episode,
    assets: episode.assets.map(indexOf),
  }));
  return { paths: [...indices.keys()], episodes: packed };
}

export function unpackBaCatalog(catalog: BaCatalog): Episode[] {
  // Direct imports outside Vite (including Vitest) use the original JSON.
  if (Array.isArray(catalog)) return catalog;
  return catalog.episodes.map((episode) => ({
    ...episode,
    assets: episode.assets.map((index) => catalog.paths[index]),
  }));
}
