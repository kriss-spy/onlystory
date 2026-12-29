import type { Preferences } from '../../model';
import { applyBaRow, initialBaState } from './state';
import type { BaProgram, BaRow, BaState } from './types';

export interface BaPlayback {
  node: string;
  path: readonly string[];
  seek: number;
  finish: number;
  replay: number;
  program: BaProgram;
  textLocale: Preferences['textLocale'];
  playerName: string;
  completed?: BaState;
}

export function prepareBaStep(before: BaPlayback, next: BaPlayback) {
  const { program, node, path, textLocale } = next;
  const byId = new Map(program.steps.map((s) => [s.id, s]));
  const current = byId.get(node);
  if (!current) return null;

  const advancing =
    !!before.node &&
    before.path.at(-1) === before.node &&
    path.length === before.path.length + 1 &&
    path.at(-1) === node &&
    before.path.every((id, i) => path[i] === id);
  const leaving = advancing ? (byId.get(before.node)?.afterRows ?? []) : [];
  const translated =
    textLocale === 'ja' ? undefined : program.rowLocales?.[textLocale];
  const apply = (state: BaState, row: BaRow) =>
    applyBaRow(
      state,
      translated?.[row.row] !== undefined
        ? { ...row, TextJp: translated[row.row] }
        : row,
      program.assets,
    );

  // A repeated ID changes which afterRows the replay below skips. Only a
  // complete, unambiguous prefix can stand in for that replay.
  const cached =
    advancing &&
    before.program === program &&
    before.textLocale === textLocale &&
    before.playerName === next.playerName &&
    before.seek === next.seek &&
    before.finish === next.finish &&
    before.replay === next.replay &&
    byId.size === program.steps.length &&
    before.path.every((id) => byId.has(id)) &&
    new Set(path).size === path.length &&
    before.completed;

  let state = cached || initialBaState();
  if (!cached) {
    for (const id of path.slice(0, -1)) {
      const step = byId.get(id);
      for (const row of step?.rows ?? []) state = apply(state, row);
      if (id !== before.node || !advancing)
        for (const row of step?.afterRows ?? []) state = apply(state, row);
    }
  }
  return { state, advancing, current, leaving, apply };
}
