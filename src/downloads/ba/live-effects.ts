import type { BaAssetPlan, BaCatalogEntry } from '../ba-live';
import { canonicalBaScriptLine } from '../../playback/ba/script';
import { scriptEffects } from '../../playback/ba/script-effects';
import recipe from './recipe.json';

// These reference textures are not part of the game's live media catalog.
// The desktop downloader verifies the pinned original by SHA-256. CRCs here
// identify the same bytes for the catalog transfer interface.
const referenceCrc = new Map([
  ['FX_TEX_Smoke_17', '2199582379'],
  ['BA_UnderFire_Fire1', '1347417519'],
  ['BA_UnderFire_Fire2', '3322991162'],
  ['BA_UnderFire_Fire3', '634552088'],
  ['BA_UnderFire_HardRain', '992331859'],
]);

export function planLiveEffects(
  rows: Record<string, unknown>[],
  catalog: BaCatalogEntry[],
  online: boolean,
  prefix: string,
  addInput: (entry: BaCatalogEntry) => number,
  outputs: BaAssetPlan['outputs'],
  effects: Record<string, string>,
) {
  const required = new Set<string>();
  for (const row of rows) {
    const effect = scriptEffects.get(Number(row.BGEffect));
    if (effect)
      required.add(
        effect.kind === 'smoke'
          ? 'FX_TEX_Smoke_RGB_15'
          : 'FX_TEX_Bulletline_02',
      );
    if (row.BGEffect === 3134544579 && online)
      for (const name of referenceCrc.keys()) required.add(name);
    for (const line of String(row.ScriptKr ?? '').split('\n')) {
      const [command, action, value] = canonicalBaScriptLine(line).split(';');
      if (command === '#fx' && action === 'Shot_Center')
        required.add('FX_TEX_Hit_01');
      if (!/^#[1-5]$/.test(command) || action !== 'fx') continue;
      if (value === 'nkultra') {
        required.add('FX_TEX_Flare_03');
        required.add('FX_TEX_Noise_15');
      } else if (value === 'nkultrabreak') {
        required.add('FX_TEX_Lightning_RGB_02a');
        required.add('FX_TEX_Circle_01');
        required.add('FX_TEX_Stretch_Scroll_06');
      }
    }
  }
  for (const name of required) {
    const url = prefix + '/effects/' + name + '.png';
    const crc = referenceCrc.get(name);
    if (crc) {
      const source = recipe.inputs.find((input) => input.alias === name);
      if (!source) continue;
      const input = addInput({
        name: source.filename,
        path: source.filename,
        url: source.url,
        bytes: source.bytes,
        crc,
        pinnedId: source.id,
        assetType: 'media',
      });
      outputs.push({ kind: 'copy', url, input, mime: 'image/png' });
      effects[name] = url;
      continue;
    }
    // Texture names are stable. ZIP indices, bundle hashes and Unity path IDs
    // can change between patches, so resolve the current member by family.
    const family =
      name === 'FX_TEX_Noise_15' ? '_mxdependency-textures' : '_mxprolog';
    for (const entry of catalog) {
      const member = entry.memberPaths?.find((path) =>
        entry.md5
          ? path ===
            (name === 'FX_TEX_Noise_15'
              ? 'assets-_mx-effectsfreezed-texture-_mxdependency-2024-11-18_001_assets_all_1624859214.bundle'
              : name === 'FX_TEX_Smoke_RGB_15' ||
                  name === 'FX_TEX_Bulletline_02'
                ? 'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2021-10-29_001_assets_all_1805945141.bundle'
                : 'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2024-11-18_assets_all_3056756961.bundle')
          : path.includes(
              'effectsfreezed-texture-' + family + '-2025-07-02_assets_all_',
            ),
      );
      if (!member) continue;
      outputs.push({
        kind: 'texture',
        url,
        name,
        input: addInput(entry),
        member,
      });
      effects[name] = url;
      break;
    }
  }
}
