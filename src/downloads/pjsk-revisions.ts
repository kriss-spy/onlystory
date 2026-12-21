import type { Program } from '../playback/pjsk/types';
import type { PjskFile, PjskRecipe } from './pjsk-recipe';
import live2dRevisions from './pjsk-live2d-revisions.json';

type ScenarioRevision = {
  sha256: string;
  bytes: number;
  program: string;
  text?: string;
  models?: string[];
  audio?: boolean;
};
type AudioSupplement = Partial<
  Record<'voices' | 'sounds', Record<string, Program['media']['files'][number]>>
>;
type ModelSupplement = {
  model: Program['media']['models'][string];
  settings: PjskRecipe['models'][number];
  files: Program['media']['files'];
};
export type DownloadFile = PjskFile & { alternate?: PjskRecipe['scenario'] };
const live2dPins: Record<string, { sha256: string; bytes: number }> =
  live2dRevisions;
export function withModelRevision(file: PjskFile): DownloadFile {
  const pin = file.sourceUrl && live2dPins[file.sourceUrl];
  if (!pin || !file.sha256) return file;
  return {
    ...file,
    alternate: {
      ...pin,
      sourceUrl: file.sourceUrl,
      url: file.url.replace(file.sha256, pin.sha256),
    },
  };
}

export async function scenarioRevision(recipe: PjskRecipe) {
  if (!recipe.entry.id.startsWith('pjsk-cn-event-')) return;
  const revisions: Record<string, ScenarioRevision> = (
    await import('./pjsk-scenario-revisions.json')
  ).default;
  const entry = revisions[recipe.entry.id];
  if (!entry) return;
  const revised =
    entry.models || entry.audio
      ? {
          ...recipe,
          media: {
            ...recipe.media,
            models: { ...recipe.media.models },
            files: [...recipe.media.files],
          },
          models: [...recipe.models],
        }
      : recipe;
  if (entry.models) {
    const supplements = (await import('./pjsk-supplemental-models.json'))
      .default as unknown as Record<string, ModelSupplement>;
    for (const costume of entry.models) {
      const { model, settings, files } = supplements[costume];
      revised.media.models[costume] = model;
      revised.media.files.push(...files);
      revised.models.push(settings);
    }
  }
  if (entry.audio) {
    const audio: Record<string, AudioSupplement> = (
      await import('./pjsk-supplemental-audio.json')
    ).default;
    for (const group of ['voices', 'sounds'] as const) {
      revised.media[group] = { ...recipe.media[group] };
      for (const [name, file] of Object.entries(
        audio[recipe.entry.id][group] ?? {},
      )) {
        revised.media[group][name] = file.url;
        revised.media.files.push(file);
      }
    }
  }
  return {
    recipe: revised,
    text: entry.text
      ? '/private/pjsk/assets/' + entry.text + '.json'
      : recipe.text.url,
    scenario: {
      url: '/private/pjsk/assets/' + entry.sha256 + '.asset',
      sourceUrl: recipe.scenario.sourceUrl,
      bytes: entry.bytes,
      sha256: entry.sha256,
    },
    program: '/private/pjsk/assets/' + entry.program + '.json',
  };
}
