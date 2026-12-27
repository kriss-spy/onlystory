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
