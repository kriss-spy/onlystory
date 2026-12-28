import { canonicalBaScriptLine } from './script.ts';

export function baTimeline(script: string) {
  if (!/#timelineNS;/i.test(script)) return;
  return script
    .split('\n')
    .map(canonicalBaScriptLine)
    .find((line) => line.startsWith('#timelineNS;'))
    ?.split(';')[1];
}

// Local renders use the exact prefab name. Never derive a scenario movie
// from a partial match, a volume number or a catalog basename.
export function cutsceneFilename(path: string) {
  const stem = /^ScCutScene\/(ScCutScene_\d+_\d+)$/.exec(path)?.[1];
  return stem && stem + '.mp4';
}

export function cutsceneUrl(episodeId: string, path: string) {
  const episode = /^ba-(jp|gl)-(\d+)$/.exec(episodeId);
  const file = cutsceneFilename(path);
  if (!episode || !file) return;
  const root = episode[1] === 'gl' ? 'ba-gl' : 'ba-live';
  return `/private/${root}/${episode[2]}/media/cutscenes/${file}`;
}

export function cutsceneFiles(rows: Record<string, unknown>[]) {
  const paths = new Map<string, string>();
  for (const row of rows) {
    const path = baTimeline(String(row.ScriptKr ?? ''));
    const file = path && cutsceneFilename(path);
    if (path && file) paths.set(file, path);
  }
  return paths;
}

export const captionTimeline = 'ScCutScene/ScCutScene_52000_01';
export interface BaCutsceneCaption {
  start: number;
  end: number;
  ja: string;
  en?: string;
}
