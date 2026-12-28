import metadata from './main-background-effects.json' with { type: 'json' };
import type { BaRow } from './types';

// JP and Global contain these script tokens but no ScenarioBGEffect rows.
// Keep the original IDs and distinguish browser compositions from prefab names.
type Effect =
  | { token: '[연기]'; kind: 'smoke' }
  | {
      token: '[총성2]' | '[총성3]' | '[총격 3]';
      kind: 'gunfire';
      group: number;
      row: number;
      sound: string;
      duration: number;
    };

export const scriptEffects = new Map<number, Effect>([
  [1851682098, { token: '[연기]', kind: 'smoke' }],
  [
    2461497518,
    {
      token: '[총성2]',
      kind: 'gunfire',
      group: 90001010,
      row: 41,
      sound: 'SE_SMG_01',
      duration: 500,
    },
  ],
  [
    1621451241,
    {
      token: '[총성3]',
      kind: 'gunfire',
      group: 90001010,
      row: 42,
      sound: 'SE_Rapid_01',
      duration: 1000,
    },
  ],
  [
    2298143578,
    {
      token: '[총격 3]',
      kind: 'gunfire',
      group: 90001080,
      row: 7,
      sound: 'SE_Rapid_02',
      duration: 1500,
    },
  ],
]);

export function supportsBackgroundEffect(
  group: number | undefined,
  index: number,
  row: Pick<BaRow, 'BGEffect' | 'Sound' | 'ScriptKr'>,
) {
  if (Object.hasOwn(metadata, row.BGEffect)) return true;
  const cue = scriptEffects.get(row.BGEffect);
  if (!cue) return false;
  if (cue.kind === 'smoke')
    return group === 1004002 && (index === 115 || index === 116);
  return (
    group === cue.group &&
    index === cue.row &&
    row.Sound === cue.sound &&
    row.ScriptKr === `#wait;${cue.duration}`
  );
}
