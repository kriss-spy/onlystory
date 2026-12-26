import outputs from './outputs.json' with { type: 'json' };
import { catalogIndex } from './catalog-batch';
import type { BaCatalogEntry } from '../ba-live';

// JP stores scenario effects as Unity AudioClips. The dated bundle name
// survives patches, but the hash, archive number and clip path ID can change.
const bundleKey = (member: string) =>
  member
    .split('/')
    .at(-1)!
    .replace(/_assets_all_[a-f0-9]+\.bundle$/i, '');

export const liveSoundPacks = catalogIndex((catalog) => {
  const members = new Map<string, { entry: BaCatalogEntry; member: string }>();
  for (const entry of catalog)
    for (const member of entry.memberPaths ?? [])
      if (member.includes('audio-'))
        members.set(bundleKey(member), { entry, member });
  const sounds = new Map<string, { entry: BaCatalogEntry; member: string }>();
  for (const output of outputs) {
    if (output.kind !== 'vorbis' || !output.name || !output.member) continue;
    const pack = members.get(bundleKey(output.member));
    if (pack) sounds.set(output.name, pack);
  }
  return sounds;
});
