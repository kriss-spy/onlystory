import { localizedText, playerNameText } from '../../model';
import type { Preferences, Scene, StoryNode } from '../../model';
import type { BaState } from './types';

function adjustedPauses(
  text: string,
  pauses: Scene['textPauses'],
  format: (value: string) => string,
) {
  if (!pauses?.length || !text.includes('[USERNAME]')) return pauses;
  const characters = Array.from(text);
  return pauses.map((pause) => ({
    ...pause,
    offset: Array.from(format(characters.slice(0, pause.offset).join('')))
      .length,
  }));
}

export function dialoguePauses(node: StoryNode, preferences: Preferences) {
  const pauses =
    node.scene.textPausesLocales?.[preferences.textLocale] ??
    node.scene.textPauses;
  if (node.playerName?.token !== '[USERNAME]') return pauses;
  return adjustedPauses(
    localizedText(node.text, preferences.textLocale),
    pauses,
    (text) => playerNameText(text, preferences, node.playerName),
  );
}

// Substitute after parsing source markup so names remain literal text.
export function baSceneText(state: BaState, preferences: Preferences): BaState {
  const format = (text: string) =>
    playerNameText(text, preferences, {
      token: '[USERNAME]',
      fallback: 'プレイヤー',
      fallbackLocales: {
        ja: 'プレイヤー',
        en: 'Sensei',
        'zh-CN': '玩家',
        ru: 'Сенсей',
      },
    });
  return {
    ...state,
    captions: state.captions.map((caption) => ({
      ...caption,
      text: format(caption.text),
      pauses: adjustedPauses(caption.text, caption.pauses, format),
    })),
    place: format(state.place),
    title: format(state.title),
  };
}
