import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { scriptNameHash } from '../../../scripts/ba-script-name.mjs';
import type { BaActorAsset } from '../../playback/ba/types';
import { catalogIndex } from './catalog-batch';
import type { BaCatalogEntry } from '../ba-live';

export interface LiveCharacterModel {
  model: string;
  actors: string[];
  parts: { input: number; member?: string }[];
}

// Folder imports can reuse the same pack for many chapters. Read only its directory here.
const directories = new WeakMap<File, Promise<string[]>>();
export function bundleMembers(file: File) {
  let members = directories.get(file);
  if (!members) {
    members = (async () => {
      const zip = new ZipReader(new BlobReader(file));
      try {
        return (await zip.getEntries())
          .filter(
            (entry) => !entry.directory && /\.bundle$/i.test(entry.filename),
          )
          .map((entry) => entry.filename);
      } catch {
        // Unreadable optional archives must not block the rest of the folder.
        return [];
      } finally {
        await zip.close();
      }
    })();
    directories.set(file, members);
  }
  return members;
}

interface BundlePart {
  entry: BaCatalogEntry;
  member?: string;
  rank: string;
}

// These exact Global updates contain another actor's skeleton and texture
// (0050, 0051 and 0091 respectively). The numbered packs in the same
// catalog contain matching model IDs, including Izumi's faces 08 and 09.
const mismatchedPacks = new Set([
  'a7f51fb15c6ba2e271e5730e54ba1132',
  'e88221bbcc2da4f85494c43f83aa355e',
  '28923d9dfd0181df67a7f1bc831e5ff7',
  'bb994f38b90518b12735b5514b641089',
  '18166afeefcbe4979301439d1ea68166',
  '12695e990dbe526b7a840ce490c6a867',
]);

const indexBundles = catalogIndex((catalog) => {
  const index = new Map<
    string,
    { textassets?: BundlePart; textures?: BundlePart; combined: BundlePart[] }
  >();
  for (const entry of catalog) {
    if (entry.md5 && mismatchedPacks.has(entry.md5)) continue;
    for (const file of entry.memberPaths ?? [entry.name]) {
      const name = file.split('/').at(-1)!.toLowerCase();
      const model =
        /spinecharacters-(.+?)-_mx/.exec(name)?.[1] ??
        /(?:^|-)([^-]+_spr)(?:-|\.bundle$)/.exec(name)?.[1];
      if (!model) continue;
      const parts = index.get(model) ?? { combined: [] as BundlePart[] };
      index.set(model, parts);
      const role = /-(textassets|textures)(?:-|\.)/.exec(name)?.[1];
      // Prefer newer split assets, as in scripts/ba_asset_plan.py. Prologue
      // packs can contain several complementary members for one character.
      const date = /\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? '';
      const patch = /UpdatePatch_v(\d+)/i.exec(entry.name)?.[1] ?? '0';
      const part = {
        entry,
        member: entry.memberPaths ? file : undefined,
        rank: [date, patch.padStart(10, '0'), entry.name, file].join('/'),
      };
      if (role === 'textassets' || role === 'textures') {
        if (!parts[role] || parts[role].rank < part.rank) parts[role] = part;
      } else if (
        (entry.md5 && name.includes('_mxdependency-')) ||
        name.includes('_mxprolog-') ||
        name === model + '.bundle'
      ) {
        parts.combined.push(part);
      }
    }
  }
  for (const parts of index.values()) {
    if (parts.combined.length > 1)
      parts.combined.sort((a, b) => a.rank.localeCompare(b.rank));
  }
  return index;
});

const characterLookupCache = new WeakMap<
  Record<string, unknown>[],
  {
    byHash: Map<unknown, Record<string, unknown>>;
    byName: Map<unknown, Record<string, unknown>>;
  }
>();

function indexCharacters(
  characters: Record<string, unknown>[],
  reuseTableIndexes: boolean,
) {
  const cached = reuseTableIndexes && characterLookupCache.get(characters);
  if (cached) return cached;
  const byHash = new Map<unknown, Record<string, unknown>>();
  const byName = new Map<unknown, Record<string, unknown>>();
  for (const c of characters) {
    byHash.set(c.CharacterName, c);
    byName.set(c.NameKR, c);
  }
  const index = { byHash, byName };
  if (reuseTableIndexes) characterLookupCache.set(characters, index);
  return index;
}

export function planCharacters(
  actors: Set<string>,
  characters: Record<string, unknown>[],
  catalog: BaCatalogEntry[],
  prefix: string,
  addInput: (entry: BaCatalogEntry) => number,
  missing: { kind: string; reference: string }[],
  reuseTableIndexes = false,
) {
  const { byHash, byName } = indexCharacters(characters, reuseTableIndexes);
  const bundles = indexBundles(catalog);
  const models = new Map<string, LiveCharacterModel>();
  const assets: Record<string, BaActorAsset> = Object.create(null);
  for (const actor of actors) {
    const row =
      byHash.get(scriptNameHash(actor)) ??
      byName.get(actor) ??
      (actor.startsWith('통신') ? byName.get(actor.slice(2)) : undefined);
    const name = String(row?.NameJP || actor);
    // An invisible entry keeps the reader usable when a model is missing.
    assets[actor] = {
      model: 'invisible',
      invisible: true,
      name,
      signal: false,
      skeleton: '',
      atlas: '',
      pages: [],
    };
    const prefab = String(row?.SpinePrefabName ?? '')
      .split(/[\\/]/)
      .at(-1)!
      .replace(/^CharacterSpine_/i, '')
      .replace(/ND$/, '');
    if (!prefab && row) continue;
    if (!/^[a-z0-9_]+$/i.test(prefab)) {
      missing.push({ kind: 'character', reference: actor });
      continue;
    }
    const mask = /^(saori|atsuko|ch0144|ch0212)_mask$/i.exec(prefab);
    const model = mask
      ? mask[1] + '_spr'
      : /spr$/i.test(prefab)
        ? prefab
        : prefab + '_spr';
    const key = model.toLowerCase();
    let plan = models.get(key);
    if (!plan) {
      const match = bundles.get(key);
      if (
        !match ||
        (!match.textassets && !match.textures && !match.combined.length)
      ) {
        missing.push({ kind: 'character-bundle', reference: model });
        continue;
      }
      const selected =
        match.textassets && match.textures ? [] : [...match.combined];
      if (match.textassets) selected.push(match.textassets);
      if (match.textures) selected.push(match.textures);
      plan = {
        model,
        actors: [],
        parts: selected.map(({ entry, member }) => ({
          input: addInput(entry),
          member,
        })),
      };
      models.set(key, plan);
    }
    plan.actors.push(actor);
    const base = prefix + '/characters/' + plan.model + '/' + plan.model;
    assets[actor] = {
      model: plan.model,
      name,
      signal: row?.Shape === 'Signal',
      skeleton: base + '.skel',
      atlas: base + '.atlas',
      pages: [],
      ...(mask ? { skin: 'Mask_01' } : {}),
    };
  }
  return { assets, models: [...models.values()] };
}
