import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { allEpisodes, episodeById, gameById } from '../content';
import { catalogTitleLocales } from '../localized-titles';
import type { Locale, Preferences } from '../model';
import { usePlaybackPreferences, useStore } from '../store';

export const settingsSections = [
  'Reading',
  'Appearance',
  'Audio',
  'Language',
  'Library',
] as const;
export type SettingsSection = (typeof settingsSections)[number];
export const appearances = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const;

export const localeNames = { en: 'English', 'zh-CN': '中文', ja: '日本語' };
export const languageNames = {
  en: 'English',
  'zh-CN': 'Chinese',
  ja: 'Japanese',
};
export const locales = Object.keys(localeNames) as Locale[];

// The drawer and quick commands share the same game overrides and available languages.
export function useSettingsOptions() {
  const { data, preferences } = useStore();
  const p = usePlaybackPreferences();
  const { pathname } = useLocation();
  const [, route, gameId, storyId] = pathname.split('/');
  const scope = gameById(gameId)?.id ?? ('defaults' as const);
  const currentStory = route === 'read' ? episodeById(storyId) : undefined;
  const episodes = allEpisodes();
  const catalogLocales = useMemo(
    () =>
      scope === 'defaults'
        ? new Set<string>(locales)
        : catalogTitleLocales(episodes, scope),
    [scope, episodes],
  );
  const textLocales = useMemo(() => {
    if (currentStory) return currentStory.textLocales ?? [];
    if (scope === 'defaults') return locales;
    return [
      ...new Set(
        episodes
          .filter(
            (episode) => episode.game === scope && episode.origin === 'game',
          )
          .flatMap((episode) => episode.textLocales ?? []),
      ),
    ];
  }, [currentStory, scope, episodes]);

  const scoped = (patch: Partial<Preferences>) =>
    scope === 'defaults'
      ? preferences(patch)
      : preferences({
          games: {
            ...data.preferences.games,
            [scope]: { ...data.preferences.games?.[scope], ...patch },
          },
        });
  return { scope, p, scoped, currentStory, catalogLocales, textLocales };
}
