import sounds from './emotion-sounds.json';
import type { BaState } from './types';

// ScenarioCharacterEmotion row 872015076 maps [딴생각] to Think. Only
// live imports resolve this clip. Pinned recipes keep their original inventory.
export const liveEmotionSounds: Readonly<Record<string, string>> = {
  ...sounds,
  '[딴생각]': 'SFX_Emoticon_Motion_Think',
};

export function baEmotionSounds(state: BaState): string[] {
  return Object.values(state.actors).flatMap((actor) => {
    const sound = liveEmotionSounds[actor.emotion ?? ''];
    return actor.visible && sound ? [sound] : [];
  });
}
