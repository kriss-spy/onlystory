import type { BaAssetPlan, BaCatalogEntry } from '../ba-live';
import recipe from './recipe.json';
import names from '../../playback/ba/emotions.json';
import effects from '../../playback/ba/background-effects.json';
import { emotionComposition } from '../../playback/ba/emotion-composition';
import { canonicalBaScriptLine } from '../../playback/ba/script';

// The atlas belongs to the prologue, even for later event stories. Its ZIP
// number and bundle hash change between patches, so bind the current catalog
// member instead of mixing downloads from different game versions.
const sprites = new Map(
  recipe.outputs.flatMap((output) => {
    if (
      output.kind !== 'texture' ||
      output.name !== 'Emoji' ||
      !output.crop ||
      !output.member
    )
      return [];
    return [
      [
        output.url
          .split('/')
          .at(-1)!
          .replace(/\.png$/, ''),
        { member: output.member, crop: output.crop },
      ],
    ] as const;
  }),
);
const atlasKey = (member: string) =>
  member
    .split('/')
    .at(-1)!
    .replace(/_assets_all_[a-f0-9]+\.bundle$/i, '');

export function planLiveEmotions(
  rows: Record<string, unknown>[],
  catalog: BaCatalogEntry[],
  prefix: string,
  addInput: (entry: BaCatalogEntry) => number,
  outputs: BaAssetPlan['outputs'],
  emotions: Record<string, string>,
) {
  if (!catalog.length) return;
  const required = new Set<string>();
  for (const row of rows) {
    for (const raw of String(row.ScriptKr ?? '').split('\n')) {
      const [command, action, token] = canonicalBaScriptLine(raw).split(';');
      if (action !== 'em' || !/^#[1-5]$/.test(command)) continue;
      // The surprise overlay combines the exclamation and question sprites.
      if (token === '[?!]' || token === '?!') required.add('Emoji_Question');
      const sprite = names[token as keyof typeof names];
      if (sprite)
        for (const piece of emotionComposition(sprite).pieces)
          required.add(piece.sprite);
    }
    const effect = effects[String(row.BGEffect) as keyof typeof effects];
    if (effect?.includes('Love')) required.add('Emoji_Heart');
    if (effect && /Fireworks|Shining/.test(effect))
      required.add('Emoji_Twinkle');
  }
  if (!required.size) return;
  const atlas = sprites.get('Emoji_Action')!;
  const key = atlasKey(atlas.member);
  for (const entry of catalog) {
    const member = entry.memberPaths?.find((name) =>
      entry.md5
        ? name ===
          'prologdepengroup-assets-_mx-uis-atlas-_mxprolog-2024-11-18_assets_all_1611534265.bundle'
        : name.includes('uis-atlas-') && atlasKey(name) === key,
    );
    if (!member) continue;
    for (const sprite of required) {
      const template = sprites.get(sprite);
      if (!template) continue;
      const url = prefix + '/emotion/' + sprite + '.png';
      outputs.push({
        kind: 'texture',
        name: 'Emoji',
        sprite,
        member,
        input: addInput(entry),
        url,
        ...(member === template.member ? { crop: template.crop } : {}),
      });
      emotions[sprite] = url;
    }
    return;
  }
}
