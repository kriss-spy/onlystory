import type { StoryEvent } from './catalog';
import {
  storyTitles,
  collectionTitles,
  titleSearchValues,
} from './localized-titles';
import { baSpeakers, containsBaTerm, matchSpeaker } from './ba-search';
import { featuredSchools } from './ba-schools';
import { pjskGroups } from './pjsk-groups';
import type { Episode } from './model';
import { normalizeSearch } from './search';

const fields = (values: (string | undefined)[]) =>
  [...new Set(values)].flatMap((value) =>
    value ? [{ value, text: normalizeSearch(value) }] : [],
  );
function contains(game: Episode['game'], text: string, term: string) {
  return game === 'ba' ? containsBaTerm(text, term) : text.includes(term);
}

export function matchesStory(story: Episode, query: string) {
  if (!query.trim()) return true;
  const text = normalizeSearch(
    [...titleSearchValues(story), story.description].join(' '),
  );
  const names = baSpeakers(story);
  return normalizeSearch(query)
    .split(' ')
    .every(
      (term) => contains(story.game, text, term) || matchSpeaker(names, term),
    );
}

export function indexCatalog(events: StoryEvent[]) {
  return events.map((event) => ({
    event,
    titles: fields([event.title, ...event.stories.flatMap(collectionTitles)]),
    context: fields([
      ...featuredSchools(event).map((school) => school.name),
      ...pjskGroups
        .filter(
          (group) =>
            event.game === 'pjsk' &&
            event.stories.some((story) => story.group === group.id),
        )
        .map((group) => group.label),
      event.id
        .match(/^ba-(?:jp|gl)-event-\d+$/)?.[0]
        .replace(/^ba-(?:jp|gl)-event-/, 'Event '),
    ]),
    stories: event.stories.map((story) => ({
      titles: fields(storyTitles(story)),
      names: baSpeakers(story),
    })),
  }));
}

export interface CatalogMatch {
  score: number;
  kind: 'title' | 'context' | 'story' | 'character';
  label: string;
  storyQuery?: string;
  count?: number;
}

export function searchCatalog(
  index: ReturnType<typeof indexCatalog>,
  query: string,
) {
  const matches = new Map<string, CatalogMatch>();
  const phrase = normalizeSearch(query);
  const terms = phrase.split(' ');
  for (const { event, titles, context, stories } of index) {
    const includes = (text: string, term: string) =>
      contains(event.game, text, term);
    let best: CatalogMatch | undefined;
    for (const { value, text } of titles) {
      if (!terms.every((term) => includes(text, term))) continue;
      const score =
        text === phrase
          ? 0
          : text.startsWith(phrase)
            ? 1
            : text.includes(phrase)
              ? 2
              : 3;
      if (!best || score < best.score)
        best = { score, label: value, kind: 'title' };
    }
    if (best) {
      matches.set(event.id, best);
      continue;
    }
    const remaining = terms.filter(
      (term) => !titles.some((field) => includes(field.text, term)),
    );
    const storyTerms = remaining.filter(
      (term) => !context.some((field) => includes(field.text, term)),
    );
    if (!storyTerms.length) {
      const field = [...context, ...titles].find((field) =>
        includes(field.text, remaining[0] ?? terms[0]),
      );
      if (field)
        matches.set(event.id, {
          score: 4,
          kind: 'context',
          label: field.value,
        });
      continue;
    }
    let count = 0;
    for (const story of stories) {
      if (
        !storyTerms.every(
          (term) =>
            story.titles.some((field) => includes(field.text, term)) ||
            matchSpeaker(story.names, term),
        )
      )
        continue;
      count++;
      const speaker = storyTerms
        .map((term) => matchSpeaker(story.names, term))
        .find(Boolean);
      const title =
        story.titles.find((field) => field.text.includes(phrase)) ??
        story.titles.find((field) => includes(field.text, storyTerms[0]));
      const score = title?.text === phrase ? 4 : speaker ? 5 : 6;
      if (!best || score < best.score) {
        best = {
          score,
          kind: speaker ? 'character' : 'story',
          label: speaker?.value ?? title!.value,
          storyQuery: storyTerms.join(' '),
        };
      }
    }
    if (best) {
      // Keep unnamed discovery buckets behind authored collections.
      if (/^Blue Archive Collection \d+$/.test(event.title)) best.score += 3;
      matches.set(event.id, { ...best, count });
    }
  }
  return matches;
}
