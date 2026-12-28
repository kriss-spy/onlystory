import { expect, it } from 'vitest';
import { resolveBaExpression } from './expressions';
import { applyBaRow, initialBaState } from './state';
import type { BaAssets, BaRow } from './types';

it('keeps NPC idle/setup poses and resolves authored expression names without case sensitivity', () => {
  expect(resolveBaExpression(undefined, ['Idle_01', '01'])).toEqual({
    mode: 'unchanged',
    animation: '',
  });
  expect(resolveBaExpression('00', ['Idle_01'])).toEqual({
    mode: 'neutral',
    animation: '',
  });
  expect(resolveBaExpression('01', ['Idle_01'])).toEqual({
    mode: 'neutral',
    animation: '',
  });
  expect(resolveBaExpression('01', ['00'])).toEqual({
    mode: 'neutral',
    animation: '00',
  });
  expect(resolveBaExpression('s2_05', ['Idle_01', 'S2_05'])).toEqual({
    mode: 'animation',
    animation: 'S2_05',
  });
  expect(resolveBaExpression('61', ['Idle_01', '01', '02'])).toEqual({
    mode: 'hold',
    animation: '',
  });
});
it('reconstructs a missing face cue from the preceding actor expression when seeking', () => {
  const assets = {
    characters: { izuna: { expressionNames: ['Idle_01', '01', '03'] } },
  } as unknown as BaAssets;
  const row = {
    row: 0,
    BGName: 0,
    BGMId: 0,
    BGEffect: 0,
    ScriptKr: '3;izuna;03;hello',
    TextJp: 'hello',
  } as BaRow;
  let state = applyBaRow(initialBaState(), row, assets);
  state = applyBaRow(state, { ...row, ScriptKr: '3;izuna;01;hello' }, assets);
  state = applyBaRow(state, { ...row, ScriptKr: '3;izuna;61;hello' }, assets);
  expect(state.actors.izuna.face).toBe('01');
  expect(state.actors.izuna.requestedFace).toBe('61');
  state = applyBaRow(state, { ...row, ScriptKr: '5;izuna' }, assets);
  expect(state.actors.izuna.face).toBe('01');
  expect(state.actors.izuna.position).toBe(5);
});

it('normalizes numeric padding only when a matching animation exists', () => {
  expect(resolveBaExpression('8', ['08']).animation).toBe('08');
  expect(resolveBaExpression('012', ['12']).animation).toBe('12');
  expect(resolveBaExpression('012', ['12', '012']).animation).toBe('012');
  expect(resolveBaExpression('8', ['S2_08']).mode).toBe('hold');
  expect(resolveBaExpression('077', ['07']).mode).toBe('hold');
});
it('resolves numbered cues on static portraits without guessing missing animated faces', () => {
  expect(resolveBaExpression('06', ['00'], 'CITIZEN_ANIMAL1_SPR')).toEqual({
    mode: 'neutral',
    animation: '00',
  });
  expect(
    resolveBaExpression('004', ['Idle_01'], 'Citizen_animal5_spr'),
  ).toEqual({
    mode: 'neutral',
    animation: '',
  });
  expect(resolveBaExpression('06', ['00', '07', '08', 'Idle_01']).mode).toBe(
    'hold',
  );
  expect(resolveBaExpression('S2_05', ['00']).mode).toBe('hold');
});

it('keeps unknown portraits and empty or banked sets unresolved', () => {
  expect(resolveBaExpression('06', ['00'], 'other').mode).toBe('hold');
  expect(resolveBaExpression('01', []).mode).toBe('hold');
  expect(resolveBaExpression('00', ['Idle_01', 'S1_00', 'S1_01']).mode).toBe(
    'hold',
  );
  expect(resolveBaExpression('01', ['Talk_01']).mode).toBe('hold');
});

it.each(['Wakamo_spr', 'atsuko_spr'])(
  'keeps the unmasked setup face in the S2 bank for %s',
  (model) => {
    const animations = ['00', '01', 'Idle_01', 'S2_01', 'S2_03', 'S2_99'];
    expect(resolveBaExpression('S2_00', animations, model)).toEqual({
      mode: 'neutral',
      animation: 'S2_01',
    });
    expect(
      resolveBaExpression('S2_00', [...animations, 'S2_00'], model),
    ).toEqual({
      mode: 'animation',
      animation: 'S2_00',
    });
    expect(resolveBaExpression('S2_00', ['00', '01'], model).mode).toBe('hold');
    expect(resolveBaExpression('99', animations, model).mode).toBe('hold');
    expect(resolveBaExpression('S2_00', animations, 'ch0159_spr').mode).toBe(
      'hold',
    );
    const assets = {
      characters: { actor: { model, expressionNames: animations } },
    } as unknown as BaAssets;
    const row = {
      row: 0,
      BGName: 0,
      BGMId: 0,
      BGEffect: 0,
      ScriptKr: '3;actor;S2_03',
      TextJp: '',
    } as BaRow;
    const before = applyBaRow(initialBaState(), row, assets);
    const after = applyBaRow(
      before,
      { ...row, ScriptKr: '3;actor;S2_00' },
      assets,
    );
    expect(after.actors.actor.face).toBe('S2_01');
    expect(after.actors.actor.requestedFace).toBe('S2_00');
  },
);

it.each(['yoheki_normal1_spr', 'yoheki_redwinter1_spr'])(
  'restores the original mask setup for the workers on %s',
  (model) => {
    const animations = ['00', '07', '08', 'Idle_01'];
    expect(resolveBaExpression('01', animations, model)).toEqual({
      mode: 'neutral',
      animation: '',
    });
    expect(
      resolveBaExpression('01', [...animations, '01'], model).animation,
    ).toBe('01');
    expect(resolveBaExpression('01', [...animations, '02'], model).mode).toBe(
      'hold',
    );
    expect(resolveBaExpression('04', animations, model).mode).toBe('hold');
    expect(resolveBaExpression('01', animations, 'other_spr').mode).toBe(
      'hold',
    );
    const assets = {
      characters: { worker: { model, expressionNames: animations } },
    } as unknown as BaAssets;
    const before = applyBaRow(
      initialBaState(),
      { ScriptKr: '3;worker;08' } as BaRow,
      assets,
    );
    expect(before.actors.worker.face).toBe('08');
    const after = applyBaRow(
      before,
      { ScriptKr: '3;worker;01' } as BaRow,
      assets,
    );
    expect(after.actors.worker.face).toBe('');
    expect(after.actors.worker.requestedFace).toBe('01');
  },
);

it.each([
  ['wakamo_spr', '02', '01', 'S2_02'],
  ['wakamo_spr', '99', '01', 'S2_99'],
  ['CH0175_spr', '99', '01', 'S2_99'],
  ['CH0159_spr', 'S2_00', 'S2_01', '00'],
])(
  'retains the separate mask or hologram on %s for %s',
  (model, cue, base, animation) => {
    const animations = [
      '00',
      '01',
      'Eye_Close_S2_01',
      'Idle_01',
      'S2_01',
      'S2_02',
      'S2_99',
    ];
    expect(resolveBaExpression(cue, animations, model)).toEqual({
      mode: 'layered',
      base,
      animation,
    });
    for (const missing of [base, animation, 'Eye_Close_S2_01'])
      expect(
        resolveBaExpression(
          cue,
          animations.filter((name) => name !== missing),
          model,
        ).mode,
      ).toBe('hold');
    expect(resolveBaExpression(cue, [...animations, cue], model)).toEqual({
      mode: 'animation',
      animation: cue,
    });
    expect(resolveBaExpression(cue, animations, 'other_spr').mode).toBe('hold');
    const assets = {
      characters: { actor: { model, expressionNames: animations } },
    } as unknown as BaAssets;
    let state = initialBaState();
    for (const ScriptKr of [
      '3;actor;' + animation,
      '3;actor;' + cue,
      '4;actor',
      '4;actor;90',
    ])
      state = applyBaRow(state, { ScriptKr } as BaRow, assets);
    expect(state.actors.actor.face).toBe(cue);
    expect(state.actors.actor.requestedFace).toBe('90');
    state = applyBaRow(
      state,
      { ScriptKr: '3;actor;' + animation } as BaRow,
      assets,
    );
    expect(state.actors.actor.face).toBe(animation);
  },
);

it('keeps the active Himari hologram face when only the bank is repeated', () => {
  const model = 'CH0159_spr';
  const expressionNames = [
    '00',
    '01',
    '03',
    'Eye_Close_S2_01',
    'S2_01',
    'S2_03',
    'S2_05',
  ];
  const assets = {
    characters: { 히마리: { model, expressionNames } },
  } as unknown as BaAssets;
  const before = applyBaRow(
    initialBaState(),
    { ScriptKr: '3;히마리;S2_03\n#wait;1000' } as BaRow,
    assets,
  );
  const after = applyBaRow(
    before,
    { ScriptKr: '3;히마리;S2\n#3;em;[...]\n#wait;3000' } as BaRow,
    assets,
  );
  expect(after.actors.히마리.face).toBe('S2_03');
  expect(after.actors.히마리.requestedFace).toBe('S2');
  expect(resolveBaExpression('S2', expressionNames, model, 'S2_03').mode).toBe(
    'unchanged',
  );
  for (const prior of [undefined, '03', 'S2_07'])
    expect(resolveBaExpression('S2', expressionNames, model, prior).mode).toBe(
      'hold',
    );
});

// Both regional scripts request these numbers. Neither skeleton inventory
// provides the requested face or an unambiguous alternate spelling.
it.each([
  ['izuna_spr', '61', 7],
  ['CH0070_spr', '012', 9],
  ['serika_spr', '21', 13],
  ['hibiki_spr', '21', 13],
  ['CH0263_spr', '91', 8],
] as const)('keeps absent %s face %s observable', (model, cue, last) => {
  const faces = Array.from({ length: last + 1 }, (_, i) =>
    String(i).padStart(2, '0'),
  );
  const animations = [...faces, '99', 'Eye_Close_01', 'Idle_01'];
  expect(resolveBaExpression(cue, animations, model).mode).toBe('hold');
  expect(resolveBaExpression(cue, [...animations, cue], model).animation).toBe(
    cue,
  );
});
