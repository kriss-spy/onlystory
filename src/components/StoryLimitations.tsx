import { TriangleAlert } from 'lucide-react';
import { useI18n } from '../i18n';
import type { AppData, Episode } from '../model';
import audit from '../playback/ba/story-limitations.json';

// JP and Global use some of the same group numbers with different assets.
// These are advisories from the offline audit, never a reason to block reading.
const copy = {
  soundtrack: [
    'Movie audio missing',
    'The movie may play without its soundtrack.',
  ],
  expression: [
    'Missing expression',
    'A character keeps their previous expression.',
  ],
  background: [
    'Missing background',
    'The previous background stays on screen.',
  ],
  music: ['Missing music', 'Part of the story plays without background music.'],
  effect: ['Missing effect', 'A background effect cannot be displayed.'],
  cutscene: [
    'Missing cutscene',
    'A 3D cutscene needs a local recording. You can skip it and keep reading.',
  ],
  videoFile: [
    'Video may be needed',
    'You may need the original video file to finish importing this story.',
  ],
  musicFile: [
    'Music may be needed',
    'You may need the original music file to finish importing this story.',
  ],
} as const;

type Issue = keyof typeof copy;
type Issues = Partial<Record<Issue, boolean | string>>;
const known: Record<string, Issues> = audit;

export function StoryLimitations({
  episode,
  data,
  details = false,
}: {
  episode: Episode;
  data: AppData;
  details?: boolean;
}) {
  const { t } = useI18n();
  if (episode.game !== 'ba') return null;
  const receipt =
    data.installed[episode.id] && data.installations?.[episode.id];
  if (receipt && receipt.baIntegrity === 'verified') return null;

  const issues: Issues = { ...known[episode.id] };
  if (receipt) {
    delete issues.videoFile;
    delete issues.musicFile;
  }
  for (const item of episode.dynamicSource?.diagnostics ?? []) {
    if (item.code === 'missing-movie-soundtrack') issues.soundtrack ??= true;
    if (item.code === 'unknown-expression') issues.expression = true;
    if (item.code === 'missing-bgname') issues.background = true;
    if (item.code === 'missing-effect-texture') issues.effect = true;
    if (item.code === 'missing-bgm') issues.music = true;
  }
  const keys = Object.keys(issues) as Issue[];
  if (!keys.length) return null;
  const messages = keys.map((key) => {
    const file = issues[key];
    return t(copy[key][1]) + (typeof file === 'string' ? ' ' + file : '');
  });
  const icon = <TriangleAlert size={14} aria-hidden="true" />;
  if (details)
    return (
      <div className="story-limitations">
        {icon}
        <div>
          {messages.map((message, i) => (
            <div key={keys[i]}>{message}</div>
          ))}
        </div>
      </div>
    );
  return (
    <span className="story-caution" title={messages.join(' ')}>
      {icon}
      <span>{keys.map((key) => t(copy[key][0])).join(' · ')}</span>
    </span>
  );
}
