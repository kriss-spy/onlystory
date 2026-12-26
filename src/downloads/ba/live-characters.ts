import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { scriptNameHash } from '../../../scripts/ba-script-name.mjs';
import type { BaActorAsset } from '../../playback/ba/types';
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

const bundleIndexCache = new WeakMap<
  BaCatalogEntry[],
  Map<
    string,
    { textassets?: BundlePart; textures?: BundlePart; combined: BundlePart[] }
  >
>();

function indexBundles(catalog: BaCatalogEntry[]) {
  const cached = bundleIndexCache.get(catalog);
  if (cached) return cached;
  const index = new Map<
    string,
    { textassets?: BundlePart; textures?: BundlePart; combined: BundlePart[] }
  >();
  for (const entry of catalog) {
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
      } else if (name.includes('_mxprolog-') || name === model + '.bundle') {
        parts.combined.push(part);
      }
    }
  }
  for (const parts of index.values()) {
    if (parts.combined.length > 1)
      parts.combined.sort((a, b) => a.rank.localeCompare(b.rank));
  }
  bundleIndexCache.set(catalog, index);
  return index;
}

const characterLookupCache = new WeakMap<
  Record<string, unknown>[],
  {
    byHash: Map<unknown, Record<string, unknown>>;
    byName: Map<unknown, Record<string, unknown>>;
  }
>();

function indexCharacters(characters: Record<string, unknown>[]) {
  let cached = characterLookupCache.get(characters);
  if (cached) return cached;
  const byHash = new Map<unknown, Record<string, unknown>>();
  const byName = new Map<unknown, Record<string, unknown>>();
  for (const c of characters) {
    byHash.set(c.CharacterName, c);
    byName.set(c.NameKR, c);
  }
  cached = { byHash, byName };
  characterLookupCache.set(characters, cached);
  return cached;
}

export function planCharacters(
  actors: Set<string>,
  characters: Record<string, unknown>[],
  catalog: BaCatalogEntry[],
  prefix: string,
  addInput: (entry: BaCatalogEntry) => number,
  missing: { kind: string; reference: string }[],
) {
  const { byHash, byName } = indexCharacters(characters);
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
