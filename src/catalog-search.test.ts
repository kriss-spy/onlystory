import { expect, it } from 'vitest';
import { groupStoryEvents, storyRows } from './catalog';
import { indexCatalog, searchCatalog, matchesStory } from './catalog-search';
import { withBaTitles } from './ba-search';
import { featuredSchools } from './ba-schools';
import { episodes } from './fixtures';
import definitions from '../scripts/ba-library.json';
import type { Episode } from './model';

function live(group: number, region = 'jp'): Episode {
  const entry = definitions.find((item) => item.group === group)!;
  return withBaTitles({
    ...episodes[0],
    game: 'ba',
    id: `ba-${region}-${group}`,
    collectionId: entry.collectionId.replace('ba-jp-', `ba-${region}-`),
    title: entry.title,
    story:
      entry.category === 'Event'
        ? 'Event ' + entry.collectionId.split('-').at(-1)
        : entry.story,
    order: entry.order,
  });
}

it('recovers official names for old JP and Global imports without changing saved IDs or language availability', () => {
  for (const region of ['gl', 'jp']) {
    const episode = live(10003005, region);
    expect(episode.id).toBe(`ba-${region}-10003005`);
    expect(episode.collectionId).toBe(`ba-${region}-event-804`);
    expect(episode.story).toContain('ヒナ');
    expect(episode.collectionLocales?.en).toContain("Hina's Summer Break");
    expect(episode.textLocales).toEqual(episodes[0].textLocales);
    const events = groupStoryEvents([episode]);
    expect(featuredSchools(events[0]).map((school) => school.name)).toContain(
      'Gehenna',
    );
    const index = indexCatalog(events);
    for (const query of [
      'ｓｕｍｍｅｒ',
      'hina summer',
      'Event 804',
      'Gehenna',
      'Head Prefect Needs',
    ]) {
      expect(searchCatalog(index, query).has(events[0].id), query).toBe(true);
    }
  }
});

it('prioritizes collection titles over mentions and identifies the story that matched', () => {
  const events = groupStoryEvents([live(10016120), live(41010)]);
  const matches = searchCatalog(indexCatalog(events), 'rabbit');
  const mention = matches.get(events[0].id)!;
  expect(mention.kind).toBe('story');
  expect(mention.label).toContain('RABBIT');
  expect(matches.get(events[1].id)!.score).toBeLessThan(mention.score);
  expect(storyRows(events[0], mention.storyQuery).main[0].episode.id).toBe(
    'ba-jp-10016120',
  );
});

it('matches named speakers in the same story across languages without treating Hinata as Hina', () => {
  const story = live(10031020);
  for (const q of ['Hina', 'ヒナ', '陽奈', '히나']) {
    expect(matchesStory(story, q), q).toBe(true);
    expect(
      searchCatalog(indexCatalog(groupStoryEvents([story])), q).get(
        story.collectionId!,
      )?.kind,
    ).toBe('character');
  }
  expect(matchesStory(live(32180), 'hina')).toBe(false);
  expect(matchesStory(live(32180), 'hinata')).toBe(true);
});

it('supports group labels and punctuation, and keeps multi-word story matches together', () => {
  const stories = ['Blue sky', 'Rain'].map((title, index) => ({
    ...episodes[0],
    id: String(index),
    game: 'pjsk' as const,
    group: 'light_sound',
    title,
    story: 'Live concert',
  }));
  const index = indexCatalog(groupStoryEvents(stories));
  expect(searchCatalog(index, 'leo need').size).toBe(1);
  expect(searchCatalog(index, 'lnd rain').size).toBe(1);
  expect(searchCatalog(index, 'blue rain').size).toBe(0);
});

it('keeps short names separate from unrelated schools and other speakers', () => {
  const episode = {
    ...live(10003005),
    id: 'ba-jp-unknown',
    story: 'Hyakkiyako',
    collectionId: 'unknown',
    collectionLocales: {},
    collectionAliases: [],
    title: 'Chinatsu meets Hinata',
    titleLocales: {},
  };
  const index = indexCatalog(groupStoryEvents([episode]));
  expect(searchCatalog(index, 'ako').size).toBe(0);
  expect(searchCatalog(index, 'hina').size).toBe(0);
  expect(searchCatalog(index, 'hinata').size).toBe(1);
});

it('finds speakers who first appear after a battle in a joined event chapter', () => {
  const episode = live(10000090);
  expect(matchesStory(episode, 'イズナ')).toBe(false);
  episode.content = {
    format: 'ba-text-v1',
    url: '/chapter.json',
    count: 2,
    continuation: { group: 10000095, offset: 1 },
  };
  expect(matchesStory(episode, 'イズナ')).toBe(true);
});
