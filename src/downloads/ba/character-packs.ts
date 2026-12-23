import outputs from './outputs.json' with { type: 'json' };
import sources from './sources.json' with { type: 'json' };
import type { BaCatalogEntry } from '../ba-live.ts';

// The pinned JP recipes already identify the exact archive for each model part.
// Their skeleton and texture can come from different platforms.
const members = new Map<number, Set<string>>();
for (const output of outputs) {
  if (!output.member?.includes('spinecharacters-') || output.input == null)
    continue;
  const paths = members.get(output.input) ?? new Set<string>();
  paths.add(output.member);
  members.set(output.input, paths);
}

export const characterPacks: BaCatalogEntry[] = sources
  .filter((source) => members.has(source.id) && source.crc !== undefined)
  .map((source) => ({
    name: source.filename,
    url: source.url,
    path: source.path ?? `Bundle/${source.filename}`,
    bytes: source.bytes,
    crc: source.crc!,
    assetType: 'bundle',
    memberPaths: [...members.get(source.id)!],
    pinnedId: source.id,
  }));
