import { expect, it } from 'vitest';
import { defaultPreferences, passageText } from '../../model';
import type { StoryNode } from '../../model';
import { applyBaRow, initialBaState } from './state';
import { baSceneText, dialoguePauses } from './scene-text';
import type { BaRow } from './types';

it('substitutes literal names after caption markup and adjusts authored pause offsets', () => {
  const row: BaRow = {
    row: 193,
    ScriptKr: '#st;[-1200,0];serial;70;caption',
    TextJp: '担当者：[USERNAME][wa:500]先生 [USERNAME]',
    BGName: 0,
    BGMId: 0,
    Sound: '',
    Transition: 0,
    BGEffect: 0,
  };
  const state = applyBaRow(initialBaState(), row);
  state.title = '[USERNAME]の物語';
  state.place = '[USERNAME]の部屋';
  const name = '名😀$&[b]#n';
  const rendered = baSceneText(state, {
    ...defaultPreferences,
    playerName: name,
  });
  expect(rendered.captions[0].text).toBe(`担当者：${name}先生 ${name}`);
  expect(rendered.captions[0].pauses).toEqual([
    { offset: Array.from(`担当者：${name}`).length, delay: 500 },
  ]);
  expect(rendered.title).toBe(`${name}の物語`);
  expect(rendered.place).toBe(`${name}の部屋`);
  expect(state.captions[0].text).toContain('[USERNAME]');
  expect(row.TextJp).toContain('[wa:500]');
});

it('uses the same localized defaults as BA dialogue for blank and default names', () => {
  const state = { ...initialBaState(), title: '[USERNAME]' };
  const defaults = {
    ja: 'プレイヤー',
    en: 'Sensei',
    'zh-CN': '玩家',
    ru: 'Сенсей',
  };
  for (const playerName of ['', '   ', defaultPreferences.playerName]) {
    for (const textLocale of ['ja', 'en', 'zh-CN', 'ru'] as const) {
      expect(
        baSceneText(state, { ...defaultPreferences, playerName, textLocale })
          .title,
      ).toBe(defaults[textLocale]);
    }
  }
});

it('keeps Chinese dialogue waits after localized player names without mutating the JP timing', () => {
  const node: StoryNode = {
    id: '1:0',
    kind: 'text',
    speaker: '',
    text: { ja: 'はい', en: 'Yes', 'zh-CN': '你好，[USERNAME]老师！' },
    playerName: {
      token: '[USERNAME]',
      fallback: 'プレイヤー',
      fallbackLocales: { ja: 'プレイヤー', en: 'Sensei', 'zh-CN': '玩家' },
    },
    scene: {
      background: 'platform',
      actors: [],
      textPauses: [{ offset: 1, delay: 100 }],
      textPausesLocales: { 'zh-CN': [{ offset: 13, delay: 500 }] },
    },
  };
  const cn = { ...defaultPreferences, textLocale: 'zh-CN' as const };
  expect(dialoguePauses(node, cn)).toEqual([{ offset: 5, delay: 500 }]);
  expect(dialoguePauses(node, { ...cn, playerName: '😀小明' })).toEqual([
    { offset: 6, delay: 500 },
  ]);
  expect(node.scene.textPausesLocales?.['zh-CN']?.[0].offset).toBe(13);
  expect(dialoguePauses(node, { ...cn, textLocale: 'ja' })).toEqual([
    { offset: 1, delay: 100 },
  ]);
});

it('keeps Russian honorifics inflected once in dialogue and scene captions', () => {
  const text = '[USERNAME]-сенсей. Для [USERNAME]-сенсея. [USERNAME]';
  const node: StoryNode = {
    id: '1:0',
    kind: 'text',
    speaker: '',
    text: { ja: 'はい', en: 'Yes', 'zh-CN': '是', ru: text },
    playerName: {
      token: '[USERNAME]',
      fallback: 'プレイヤー',
      fallbackLocales: {
        ja: 'プレイヤー',
        en: 'Sensei',
        'zh-CN': '玩家',
        ru: 'Сенсей',
      },
    },
    scene: {
      background: 'platform',
      actors: [],
      textPausesLocales: { ru: [{ offset: text.indexOf('.'), delay: 500 }] },
    },
  };
  const caption = { ...initialBaState(), title: text };
  for (const [playerName, expected] of [
    [defaultPreferences.playerName, 'Сенсей. Для Сенсея. Сенсей'],
    ['  ', 'Сенсей. Для Сенсея. Сенсей'],
    ['Ира', 'Ира-сенсей. Для Ира-сенсея. Ира'],
    ['Сенсей', 'Сенсей-сенсей. Для Сенсей-сенсея. Сенсей'],
  ]) {
    const p = { ...defaultPreferences, textLocale: 'ru' as const, playerName };
    expect(passageText(node, p).text).toBe(expected);
    expect(baSceneText(caption, p).title).toBe(expected);
    expect(dialoguePauses(node, p)).toEqual([
      { offset: expected.indexOf('.'), delay: 500 },
    ]);
  }
});
