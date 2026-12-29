import { expect, it } from 'vitest';
import { prepareBaStep, type BaPlayback } from './replay';
import { initialBaState } from './state';
import type { BaProgram, BaRow } from './types';

const row = (row: number, ScriptKr: string, BGMId = 0): BaRow => ({
  row,
  ScriptKr,
  TextJp: '日本語',
  BGName: 0,
  BGMId,
  Sound: '',
  Transition: 0,
  BGEffect: 0,
});
const program: BaProgram = {
  version: 1,
  id: 'branch',
  assets: { characters: {} } as BaProgram['assets'],
  rowLocales: { en: ['[USERNAME][wa:100]', '', 'left', '', 'right'] },
  steps: [
    { id: 'choice', rows: [row(0, '#st;[0,0];serial;64', 10)] },
    {
      id: 'left',
      rows: [row(1, '1;A;01;hello')],
      afterRows: [row(2, '#stm;[0,0];instant;64\n#1;m2', 20)],
    },
    {
      id: 'right',
      rows: [row(3, '3;B;02;hello')],
      afterRows: [row(4, '#str;[0,0];instant;64\n#3;hide', 30)],
    },
    {
      id: 'join',
      rows: [row(5, '#zmc;instant;10,20;1500'), row(6, '#wait;100')],
    },
    { id: 'end', rows: [] },
  ],
};
const playback = (...path: string[]): BaPlayback => ({
  program,
  node: path.at(-1) ?? '',
  path,
  seek: 0,
  finish: 0,
  replay: 0,
  textLocale: 'en',
  playerName: 'Reader',
});

it('replays translated captions, places and titles without changing JP rows or the chosen branch', () => {
  const translated = structuredClone(program);
  translated.rowLocales!['zh-CN'] = [
    '你好[wa:400]，老师',
    '',
    '左',
    '',
    '右',
    '阿拜多斯',
    '序章;开端',
  ];
  translated.steps[3].rows = [row(5, '#place;학교'), row(6, '#title;서장')];
  const before = {
    ...playback('choice', 'right'),
    program: translated,
    completed: initialBaState(),
  };
  const step = prepareBaStep(before, {
    ...playback('choice', 'right', 'join'),
    program: translated,
    textLocale: 'zh-CN',
  })!;
  const exited = step.leaving.reduce(step.apply, step.state);
  expect(exited.captions.map((caption) => caption.text)).toEqual([
    '你好，老师',
    '右',
  ]);
  expect(exited.captions[0].pauses).toEqual([{ offset: 2, delay: 400 }]);
  expect(exited.music).toBe(30);
  const place = step.apply(exited, step.current.rows[0]);
  expect(place.place).toBe('阿拜多斯');
  expect(step.apply(place, step.current.rows[1]).title).toBe('序章\n开端');
  expect(step.current.rows.map((r) => r.TextJp)).toEqual(['日本語', '日本語']);
  expect(translated.rowLocales?.en).toEqual(program.rowLocales?.en);
});

it.each(['left', 'right'])(
  'matches full replay through the %s branch and runs its exit cues once',
  (branch) => {
    let before = playback();
    for (const id of ['choice', branch, 'join', 'end']) {
      const next = playback(...before.path, id);
      const step = prepareBaStep(before, next)!;
      const full = prepareBaStep({ ...before, completed: undefined }, next)!;
      if (before.completed) expect(step.state).toBe(before.completed);
      expect(step.state).toEqual(full.state);
      expect(step.leaving.map((r) => r.row)).toEqual(
        id === 'join' ? [branch === 'left' ? 2 : 4] : [],
      );
      next.completed = [...step.leaving, ...step.current.rows].reduce(
        step.apply,
        step.state,
      );
      const restore = prepareBaStep(playback(), next)!;
      expect(next.completed).toEqual(
        restore.current.rows.reduce(restore.apply, restore.state),
      );
      before = next;
    }
    expect(before.completed?.captions.map((c) => c.text)).toEqual([
      '[USERNAME]',
      branch,
    ]);
    expect(before.completed?.music).toBe(branch === 'left' ? 20 : 30);
    expect(before.completed?.zoom).toEqual({ x: 10, y: 20, size: 1500 });
  },
);

it('reconstructs on changed inputs, seeks, finishes, replays and incomplete playback', () => {
  const before = { ...playback('choice', 'left'), completed: initialBaState() };
  const next = playback('choice', 'left', 'join');
  for (const change of [
    { program: { ...program } },
    { textLocale: 'ja' as const },
    { playerName: 'Other' },
    { seek: 1 },
    { finish: 1 },
    { replay: 1 },
  ]) {
    const step = prepareBaStep(before, { ...next, ...change })!;
    expect(step.state.music).toBe(10);
    expect(step.state.captions[0].text).toBe(
      'textLocale' in change ? '日本語' : '[USERNAME]',
    );
    expect(step.leaving.map((r) => r.row)).toEqual([2]);
  }
  expect(prepareBaStep(playback('choice', 'left'), next)!.state.music).toBe(10);
  expect(
    prepareBaStep(before, playback('choice', 'left', 'unknown')),
  ).toBeNull();
});

it('rejects jumps, changed branches, stale nodes, unknown IDs and cycles', () => {
  for (const [from, to] of [
    [playback('choice'), playback('choice', 'left', 'join')],
    [playback('choice', 'left'), playback('choice', 'right', 'join')],
    [playback('choice', 'left'), playback('choice')],
    [playback('choice', 'left'), playback('choice', 'left')],
    [{ ...playback('choice'), node: 'left' }, playback('choice', 'left')],
    [playback('unknown', 'choice'), playback('unknown', 'choice', 'left')],
    [playback('choice', 'left'), playback('choice', 'left', 'choice')],
    [
      playback('left', 'choice', 'left'),
      playback('left', 'choice', 'left', 'join'),
    ],
  ]) {
    const completed = initialBaState();
    const step = prepareBaStep({ ...from, completed }, to)!;
    expect(step.state).not.toBe(completed);
    expect(step.state).toEqual(prepareBaStep(from, to)!.state);
  }
});
