import { scriptNameHash } from '../../../scripts/ba-script-name.mjs';
import { applyBaRow, initialBaState, rowDelay } from './state';
import { describe, expect, it } from 'vitest';
import labels from './background-effects.json';
import metadata from './main-background-effects.json';
import {
  mainAtmosphereBehindCharacters,
  mainAtmospherePlan,
} from './main-atmosphere';

describe('official main-story atmosphere composition', () => {
  it('uses native prefab layer scope for flash and scroll effects', () => {
    expect(mainAtmosphereBehindCharacters('BG_Flash')).toBe(true);
    expect(mainAtmosphereBehindCharacters('BG_ScrollB_1.0')).toBe(true);
    expect(mainAtmosphereBehindCharacters('BG_Snow_L')).toBe(false);
    expect(mainAtmosphereBehindCharacters('BG_SnowStorm_Sound')).toBe(false);
    expect(mainAtmosphereBehindCharacters('BG_Film_Grain_BG')).toBe(true);
  });
  it('keeps background-only grayscale separate from actors', () => {
    expect(mainAtmospherePlan(3538076526)).toMatchObject({
      names: ['Shader_Gray_BG'],
      backgroundFilter: 'grayscale(1)',
      characterFilter: '',
    });
    expect(mainAtmospherePlan(356899549)).toMatchObject({
      names: ['Shader_Gray'],
      backgroundFilter: 'grayscale(1)',
      characterFilter: 'grayscale(1)',
    });
  });

  it('retains both authored layers and their distinct filter scopes', () => {
    const plan = mainAtmospherePlan(3580094783)!;
    expect(plan.names).toEqual(['BG_Filter_Flashback_BG', 'Shader_Gray']);
    expect(plan.backgroundFilter).toContain('grayscale(1)');
    expect(plan.backgroundFilter).toContain('sepia(.18)');
    expect(plan.characterFilter).toBe('grayscale(1)');
    expect(mainAtmospherePlan(2609792832)!.names).toEqual([
      'Shader_Gray_BG',
      'BG_Dust_L',
    ]);
  });

  it('distinguishes persistent atmosphere from finite source effects', () => {
    expect(mainAtmospherePlan(786952175)!.finite).toBe(true);
    expect(mainAtmospherePlan(1924060894)!.finite).toBe(true);
    expect(mainAtmospherePlan(2313116516)!.finite).toBe(true);
    expect(mainAtmospherePlan(2675527592)!.finite).toBe(false);
  });

  it('does not disguise missing official metadata as dust', () => {
    expect(mainAtmospherePlan(0)).toEqual({
      names: [],
      backgroundFilter: '',
      characterFilter: '',
      finite: false,
    });
    for (const id of [3158805047, 819177196, 4089754957])
      expect(mainAtmospherePlan(id)).toBeNull();
  });

  it('applies the live wave, teleport and composite shader cues', () => {
    for (const id of [866423043, 880081110, 2105525319])
      expect(mainAtmospherePlan(id)?.finite).toBe(true);
    expect(mainAtmospherePlan(1614253765)).toMatchObject({
      names: ['Shader_Gray', 'BG_Film_Grain_notone'],
      characterFilter: 'grayscale(1)',
    });
    expect(mainAtmospherePlan(4165516611)?.backgroundFilter).toContain(
      'hue-rotate(65deg)',
    );
    expect(mainAtmospherePlan(885184297)?.names).toEqual([
      'BG_Rain_L',
      'BG_Mist_L',
    ]);
  });
  it('covers all supported IDs present in the official metadata', () => {
    for (const [id, row] of Object.entries(metadata))
      expect(mainAtmospherePlan(Number(id))!.names).toEqual(
        [row.Effect, row.Effect2].filter(Boolean),
      );
  });
});

it('renders the JP 10058100 snowstorm while keeping the flashback filter off actors', () => {
  const plan = mainAtmospherePlan(4275758524)!;
  expect(plan.names).toEqual(['BG_SnowStorm_Sound', 'BG_Filter_Flashback_BG']);
  expect(labels[4275758524]).toBe(plan.names.join(' + '));
  expect(plan.backgroundFilter).toContain('sepia(.18)');
  expect(plan.characterFilter).toBe('');
  expect(plan.finite).toBe(false);
});

it('distinguishes script labels from native prefabs and honors the timed gunfire rows', () => {
  for (const [GroupId, row, BGEffect, token, Sound, duration] of [
    [1004002, 115, 1851682098, '[연기]', '', 0],
    [1004002, 116, 1851682098, '[연기]', '', 0],
    [90001010, 41, 2461497518, '[총성2]', 'SE_SMG_01', 500],
    [90001010, 42, 1621451241, '[총성3]', 'SE_Rapid_01', 1000],
    [90001080, 7, 2298143578, '[총격 3]', 'SE_Rapid_02', 1500],
  ] as const) {
    const cue = {
      GroupId,
      row,
      BGEffect,
      Sound,
      ScriptKr: duration ? `#wait;${duration}` : '#all;hide',
      TextJp: '',
      BGName: 0,
      BGMId: 0,
      Transition: 0,
    };
    expect(scriptNameHash(token)).toBe(BGEffect);
    expect(mainAtmospherePlan(BGEffect)).toMatchObject({
      names: [token],
      finite: duration > 0,
    });
    expect(rowDelay(cue)).toBe(duration);
    const state = applyBaRow(initialBaState(), cue);
    expect(state.effect).toBe(BGEffect);
    expect(applyBaRow(state, { ...cue, BGEffect: 0 }).effect).toBe(0);
    expect(applyBaRow(state, { ...cue, GroupId: 1 }).effect).toBe(0);
    if (duration) {
      expect(applyBaRow(state, { ...cue, Sound: '' }).effect).toBe(0);
      expect(applyBaRow(state, { ...cue, ScriptKr: '#wait;200' }).effect).toBe(
        0,
      );
    }
  }
});
