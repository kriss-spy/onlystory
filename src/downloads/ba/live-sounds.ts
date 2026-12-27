import globalSounds from './global-sounds.json' with { type: 'json' };
import scenarioSounds from './scenario-sounds.json' with { type: 'json' };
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
  const sounds = new Map<
    string,
    { entry: BaCatalogEntry; member: string; clipName: string }
  >();
  // Additional clip names from the r99 JP scenario effects AudioClip index.
  // Bind to the current catalog member, never to a fixed ZIP number.
  function add(member: string, clipName: string) {
    const pack = members.get(bundleKey(member));
    if (!pack) return;
    const match = { ...pack, clipName };
    sounds.set(clipName, match);
    if (!sounds.has(clipName.toLowerCase()))
      sounds.set(clipName.toLowerCase(), match);
  }
  for (const [member, names] of Object.entries(scenarioSounds))
    for (const name of names) add(member, name);
  for (const output of outputs) {
    if (output.kind !== 'vorbis' || !output.name || !output.member) continue;
    add(output.member, output.name);
  }
  // Global 1.93 splits its clips across different dates. Only use a
  // verified individual bundle when its complete manifest name matches.
  for (const [member, names] of Object.entries(globalSounds)) {
    const pack = members.get(bundleKey(member));
    if (pack?.entry.md5 && pack.member === member)
      for (const name of names) add(member, name);
  }
  return sounds;
});
