import index from './ba-search-index.json';
import titles from './ba-localized-titles.json';
import source from './ba-route-data.json';
import {
  passageUrl,
  startSave,
  type Episode,
  type ReadingSave,
  type TitleLocales,
} from './model';

export const routeNames = {
  main: 'Main story + linked events',
  chronology: 'Community chronology',
};
export type RouteId = keyof typeof routeNames;
export function routeId(value?: string | null): RouteId | undefined {
  return value === 'main' || value === 'chronology' ? value : undefined;
}

export const routeUrl = (id: RouteId, group?: number) =>
  '/games/ba/routes/' + id + (group ? '?at=' + group : '');

export function readerUrl(
  episode: Episode,
  save?: ReadingSave,
  route?: RouteId,
) {
  return passageUrl(
    episode,
    save ?? startSave(episode),
    route ? new URLSearchParams({ route }) : undefined,
  );
}

type Collection = { title: string; groups: number[] };
const collections: Record<string, Collection> = index.collections;
const localized: Record<string, { collectionLocales?: TitleLocales }> = titles;

export interface Range {
  title: string;
  english: string;
  label: string;
  groups: number[];
  kind: 'main' | 'event' | 'group';
}

// Bounds are inclusive scenario groups, not episode numbers. A battle can
// split an episode into front/back groups. Keep both before a detour.
function range(key: string, label = '', first?: number, last?: number): Range {
  const ex = key.startsWith('ex-') ? Number(key.slice(3)) : 0;
  const collection = ex
    ? {
        title: 'Vol. EX デカグラマトン編 · 第' + ex + '章',
        groups: source.chapters[ex - 1],
      }
    : collections['ba-jp-' + key];
  const { title, groups } = collection;
  const english = ex
    ? 'Vol. EX Decagrammaton · Chapter ' + ex
    : (localized['ba-jp-' + groups[0]]?.collectionLocales?.en ?? title);
  const start = first === undefined ? 0 : groups.indexOf(first);
  const end = last === undefined ? groups.length - 1 : groups.indexOf(last);
  if (start < 0 || end < start) throw Error('Invalid reading range: ' + key);
  return {
    title,
    english,
    label,
    groups: groups.slice(start, end + 1),
    kind: key.startsWith('event-')
      ? 'event'
      : key.startsWith('group-')
        ? 'group'
        : 'main',
  };
}
const main = (volume: number, chapter: number, part = 1) =>
  range('main-series' + part + '-v' + volume + '-c' + chapter);
function buildRoute(id: RouteId) {
  const chronology = id === 'chronology';
  const events = (...ids: number[]) =>
    chronology ? ids.map((n) => range('event-' + n)) : [];
  const clubs = (...ids: number[]) =>
    chronology ? ids.map((n) => range('group-v' + n)) : [];
  const ranges = [
    range('prologue'),
    main(1, 1),
    ...clubs(1, 3, 6, 7, 8, 9, 10, 11),
    main(1, 2),
    ...events(801),
    main(2, 1),
    ...clubs(4),
    ...events(802),
    main(3, 1),
    main(3, 2),
    ...events(803),
    main(3, 3),
    ...events(804, 805, 806, 808, 809),
    ...clubs(5),
    ...events(810, 812),
    ...clubs(12, 18),
    main(4, 1),
    ...clubs(19),
    ...events(813),
    main(3, 4),
    ...events(814, 815, 816),
    ...clubs(20, 21),
    ...events(817, 818),
    chronology ? range('ex-1', '1–13', undefined, 90000120) : range('ex-1'),
    main(2, 2),
    ...events(819, 820),
    main(100, 1),
    range('main-series1-v100-c2', '1–20', undefined, 102205),
    range('event-821'),
    range('main-series1-v100-c2', '21', 102210),
    range('main-series1-v100-c3', '1–15', undefined, 103150),
    range('event-822'),
    range('main-series1-v100-c3', '16', 103160),
    range('main-series1-v100-c4', '1–6', undefined, 104060),
    range('event-823'),
    range('main-series1-v100-c4', '7–12', 104070),
    ...events(825, 826),
    main(4, 2),
    ...events(827, 828, 829, 830),
    ...clubs(25),
    main(5, 1),
    ...events(832),
    ...clubs(23),
    ...events(833),
    main(1, 3),
    ...events(834, 835, 836, 837, 838, 839, 840, 841, 842, 843, 844, 845, 846),
    main(5, 2),
    ...events(847, 848, 849),
    main(6, 1),
    main(6, 2),
    main(6, 3),
    ...events(850, 851, 852, 853),
    ...(chronology ? [range('ex-1', '14–17', 90000130)] : []),
    range('ex-2'),
    range('ex-3', '1–10', undefined, 90002100),
    range('event-854', '1–26', undefined, 10052175),
    range('ex-3', '11–21', 90002110, 90002210),
    range('event-854', '27–29', 10052180),
    range('ex-3', '22–26', 90002220),
    ...events(856),
    range('prologue-part2'),
    main(1, 1, 2),
    ...events(859, 860),
    main(2, 1, 2),
    main(2, 2, 2),
    main(3, 1, 2),
    ...events(861, 862),
  ];
  const steps = ranges.flatMap((section) =>
    section.groups.map((group) => ({ group, section })),
  );
  const positions = new Map(steps.map(({ group }, i) => [group, i]));
  return { id, ranges, steps, positions };
}
export const routes = {
  main: buildRoute('main'),
  chronology: buildRoute('chronology'),
};
export const prerequisites: Record<number, number[]> = source.prereqs;
export const routeVersion = source.version;

export function routePosition(id: string | null | undefined, episode: Episode) {
  const key = routeId(id);
  const match = /^ba-(jp|gl)-(\d+)$/.exec(episode.id);
  if (!key || !match || episode.game !== 'ba') return;
  const route = routes[key];
  const group = Number(match[2]);
  const position = route.positions.get(group);
  if (position === undefined) return;
  const next = route.steps[position + 1];
  return {
    id: key,
    group,
    region: match[1],
    next:
      next && next.group === episode.content?.continuation?.group
        ? route.steps[position + 2]
        : next,
  };
}

// Prefer the current region. A local import can supply a group missing from
// the other region. Never advance past a group missing from both.
export function resolveGroup(
  group: number,
  lookup: (id: string) => Episode | undefined,
  region = 'jp',
) {
  return (
    lookup('ba-' + region + '-' + group) ??
    lookup('ba-' + (region === 'jp' ? 'gl' : 'jp') + '-' + group)
  );
}
