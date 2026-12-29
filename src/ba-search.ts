import routeData from './ba-route-data.json';
import reference from './ba-search-index.json';
import liveEvents from './ba-live-events.json';
import translations from './ba-localized-titles.json';
import { normalizeSearch } from './search';
import type { Episode, TitleLocales } from './model';

// Global and JP use the same scenario group numbers. Live imports have their
// own collection URLs, which must remain stable for bookmarks and downloads.
const groupId = (id: string) => /^ba-(?:jp|gl)-(\d+)$/.exec(id)?.[1];
const collections = new Map<
  string,
  { id: string; title: string; jpDate?: string; chapter?: string }
>();
// JP 1.76 event artwork ships ahead of the pinned search index. Match exact
// scenario IDs so that older discovery buckets retain their original URLs.
for (const [id, { title, date, titles }] of Object.entries(liveEvents)) {
  for (const [group, chapter] of Object.entries(titles))
    collections.set(group, { id, title, jpDate: date, chapter });
}
for (const [id, { title, groups }] of Object.entries(reference.collections)) {
  for (const group of groups) collections.set(String(group), { id, title });
}

export function baCollectionId(stories: Episode[]) {
  const id = collections.get(groupId(stories[0].id) ?? '')?.id;
  // Some discovery buckets combine unrelated scenarios.
  return id &&
    stories.every(
      (story) => collections.get(groupId(story.id) ?? '')?.id === id,
    )
    ? id
    : undefined;
}

export function withBaTitles(episode: Episode): Episode {
  if (episode.game !== 'ba') return episode;
  const group = groupId(episode.id);
  if (!group) return episode;
  const collection = collections.get(group);
  const localized = (
    translations as Record<
      string,
      { titleLocales?: TitleLocales; collectionLocales?: TitleLocales }
    >
  )[`ba-jp-${group}`];
  // SpecialOperation (Decagrammaton) was discovered in generic buckets.
  // Retain the collection URL, including for catalogs already on disk.
  const exChapter =
    routeData.chapters.findIndex((groups) => groups.includes(Number(group))) +
    1;
  const bucket = /^Blue Archive Collection \d+$/.test(episode.story);
  if (exChapter && bucket) {
    return {
      ...episode,
      category: 'Main story',
      story: `Vol. EX デカグラマトン編 · 第${exChapter}章`,
      collectionLocales: {
        en: `Vol. EX Decagrammaton · Chapter ${exChapter}`,
        ...episode.collectionLocales,
      },
      collectionAliases: [...(episode.collectionAliases ?? []), episode.story],
    };
  }
  const recoveredEvent = bucket && collection?.chapter !== undefined;
  // Earlier live and local imports labeled every leftover script as an event.
  // Keep the same IDs so downloads, saves and direct collection links survive.
  if (
    bucket &&
    !recoveredEvent &&
    /^ba-(jp|gl)-discovered-\d+$/.test(episode.collectionId ?? '') &&
    episode.category === 'Event'
  ) {
    episode = { ...episode, category: 'Unclassified' };
  }
  if (!collection && !localized) return episode;
  const placeholder =
    recoveredEvent ||
    /^(?:Event \d+|Group Story \d+|Main Vol\.\d+ Ch\.\d+)$/.test(episode.story);
  return {
    ...episode,
    story: placeholder && collection ? collection.title : episode.story,
    category: recoveredEvent ? 'Event' : episode.category,
    date:
      !episode.date && episode.id.startsWith('ba-jp-') && collection?.jpDate
        ? collection.jpDate
        : episode.date,
    title:
      collection?.chapter &&
      (/^(?:Episode |イベントストーリー )\d+$/.test(episode.title) ||
        episode.title === 'Story ' + group)
        ? collection.chapter
        : episode.title,
    collectionAliases: [
      ...new Set([
        ...(episode.collectionAliases ?? []),
        episode.story,
        ...(collection ? [collection.title] : []),
        ...(localized?.collectionLocales?.en
          ? [localized.collectionLocales.en]
          : []),
      ]),
    ],
    titleLocales: { ...localized?.titleLocales, ...episode.titleLocales },
    collectionLocales: {
      ...(!bucket && localized?.collectionLocales),
      ...episode.collectionLocales,
    },
  };
}

const cast: Record<string, string[]> = reference.cast;
const speakers = new Map(
  Object.entries(reference.names).map(([jp, aliases]) => [
    jp,
    [jp, ...aliases].map((value) => ({ value, text: normalizeSearch(value) })),
  ]),
);
const knownNames = new Set(
  [...speakers.values()].flat().map((field) => field.text),
);

export function baSpeakers(episode: Episode) {
  if (episode.game !== 'ba') return [];
  const names = cast[groupId(episode.id) ?? ''] ?? [];
  const part = episode.content?.continuation;
  const combined = part
    ? [...new Set([...names, ...(cast[part.group] ?? [])])]
    : names;
  return combined.flatMap((name) => speakers.get(name) ?? []);
}

// Allow partial names while typing, but keep Hina distinct from Hinata.
export function matchSpeaker(
  names: ReturnType<typeof baSpeakers>,
  term: string,
) {
  const prefix = term.length >= 2 && !knownNames.has(term);
  return names.find((name) =>
    prefix ? name.text.startsWith(term) : name.text === term,
  );
}

// Names like Ako also occur inside unrelated school names (Hyakkiyako).
// Match complete romanized names, including the English possessive.
export function containsBaTerm(text: string, term: string) {
  if (!text.includes(term)) return false;
  if (!knownNames.has(term) || !/^[a-z]+$/.test(term)) return true;
  return text
    .split(/[^a-z]+/)
    .some((word) => word === term || word === term + 's');
}
