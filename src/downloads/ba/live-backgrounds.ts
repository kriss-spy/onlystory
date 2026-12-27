import type { BaCatalogEntry } from '../ba-live';
import type { LiveCharacterModel } from './live-characters';
import type { BaSpineBackgroundAsset } from '../../playback/ba/types';

export interface LiveBackgroundModel extends LiveCharacterModel {
  backgrounds: number[];
}

// Lobby prefabs use per-student Home skeletons. Story backgrounds share
// dated text and texture bundles, sometimes in separate patch archives.
export function planSpineBackground(
  row: Record<string, unknown>,
  id: number,
  catalog: BaCatalogEntry[],
  prefix: string,
  addInput: (entry: BaCatalogEntry) => number,
  plans: Map<string, LiveBackgroundModel>,
): BaSpineBackgroundAsset | undefined {
  const prefab = /(?:^|[\\/])SpineBG_([a-z0-9_]+)$/i.exec(
    String(row.BGFileName),
  )?.[1];
  if (!prefab) return;
  const student = /^Lobby(.+)$/i.exec(prefab)?.[1];
  // Both SC12000_01 variants point at the same skeleton in the prefab.
  const model = student
    ? student + '_home'
    : prefab.replace(/^SC12000_01_0[12]$/, 'SC12000_01');
  const key = model.toLowerCase();
  let plan = plans.get(key);
  if (!plan) {
    const match = student
      ? 'spinelobbies-' + key + '-'
      : 'spinebackground-spinebg-';
    const parts = new Map<string, { entry: BaCatalogEntry; member?: string }>();
    for (const entry of catalog) {
      for (const file of entry.memberPaths ?? [entry.name]) {
        const name = file.split('/').at(-1)!.toLowerCase();
        // Global distributes numbered dependencies without role labels.
        if (
          !name.includes(match) ||
          (!/-(?:textures|textassets)-/.test(name) &&
            !(entry.md5 && name.includes('_mxdependency-')))
        )
          continue;
        const label = name.replace(/_assets_all_[a-f0-9]+\.bundle$/, '');
        parts.set(label, {
          entry,
          member: entry.memberPaths ? file : undefined,
        });
      }
    }
    if (
      ![...parts.values()].some(({ entry }) => entry.md5) &&
      !['-textassets-', '-textures-'].every((role) =>
        [...parts.keys()].some((k) => k.includes(role)),
      )
    )
      return;
    plan = {
      model,
      actors: [],
      backgrounds: [],
      parts: [...parts.values()].map(({ entry, member }) => ({
        input: addInput(entry),
        member,
      })),
    };
    plans.set(key, plan);
  }
  plan.backgrounds.push(id);
  const base = prefix + '/backgrounds/' + plan.model + '/' + plan.model;
  return {
    renderer: 'spine',
    name: plan.model,
    skeleton: base + '.skel',
    atlas: base + '.atlas',
    pages: [],
    animation: String(row.AnimationName || 'Idle_01'),
    scale: Number(row.SpineScale ?? 1),
    x: Number(row.SpineLocalPosX ?? 0),
    y: Number(row.SpineLocalPosY ?? 0),
  };
}
