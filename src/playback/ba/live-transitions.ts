import { scriptNameHash } from '../../../scripts/ba-script-name.mjs';

export const fadeOne = scriptNameHash('fade1');

// In both live databases 11080:229 places the transition key in Sound.
// Use the matching transition table row and keep the raw script intact.
export function restoreLiveFade<T extends Record<string, unknown>>(
  group: number,
  rows: T[],
  transition: Record<string, unknown> | undefined,
): T[] {
  const row = rows[229];
  if (
    group !== 11080 ||
    row?.ScriptKr !== '#all;hide' ||
    row.Sound !== 'fade1' ||
    row.Transition !== 0 ||
    transition?.TransitionIn !== 'fade' ||
    transition.TransitionOut !== 'fade'
  )
    return rows;
  const corrected = rows.slice();
  corrected[229] = { ...row, Sound: '', Transition: fadeOne };
  return corrected;
}
