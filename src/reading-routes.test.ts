import { expect, it } from 'vitest';
import {
  routes,
  routePosition,
  resolveGroup,
  prerequisites,
  readerUrl,
} from './reading-routes';
import { parseSave, restorePassage, startSave, type Episode } from './model';
import { withBaTitles } from './ba-search';
import library from '../scripts/ba-library.json';
import source from './ba-route-data.json';

const story = (group: number, region = 'jp') =>
  ({
    id: 'ba-' + region + '-' + group,
    game: 'ba',
    nodes: [] as Episode['nodes'],
    entryNodeId: group + ':0',
  }) as Episode;

it.each(Object.values(routes))(
  'orders all chapter prerequisites before their dependents in $id',
  (route) => {
    const { steps, positions } = route;
    expect(steps.length).toBe(positions.size);
    for (const [target, required] of Object.entries(prerequisites)) {
      for (const group of required)
        expect(positions.get(group)).toBeLessThan(
          positions.get(Number(target))!,
        );
    }
    const main = new Set([
      ...library
        .filter(
          (e) =>
            e.category === 'Main story' ||
            /-event-(821|822|823|854)$/.test(e.collectionId),
        )
        .map((e) => e.group),
      ...source.chapters.flat(),
    ]);
    expect(
      new Set(steps.filter((s) => main.has(s.group)).map((s) => s.group)),
    ).toEqual(main);
    if (route.id === 'main') expect(steps.length).toBe(main.size);
    for (const [from, to] of [
      [102200, 102205],
      [102205, 10019005],
      [10019085, 102210],
      [103150, 10020005],
      [10020045, 103160],
      [104060, 10021005],
      [10021022, 104070],
      [104070, 104071],
      [90002100, 10052010],
      [10052175, 90002110],
      [90002210, 10052180],
      [10052195, 90002220],
    ]) {
      expect(routePosition(route.id, story(from))?.next?.group).toBe(to);
    }
    expect(
      routePosition(route.id, story(steps.at(-1)!.group))?.next,
    ).toBeUndefined();
  },
);

it('separates early EX from later material in community order', () => {
  const p = routes.chronology.positions;
  expect(p.get(90000120)).toBeLessThan(p.get(101010)!);
  expect(p.get(90000130)).toBeGreaterThan(p.get(104120)!);
  expect(p.get(90001010)).toBeGreaterThan(p.get(90000165)!);
  expect(p.get(90001010)).toBeGreaterThan(p.get(104120)!);
  expect(routePosition(null, story(101010))).toBeUndefined();
  expect(routePosition('main', story(10000005))).toBeUndefined();
  expect(routePosition('unknown', story(101010))).toBeUndefined();
});

it('resolves imported regional IDs and labels EX without changing collection URLs', () => {
  const gl = story(90000005, 'gl');
  const jp = story(90000005);
  const byId = (id: string) => [gl, jp].find((e) => e.id === id);
  expect(resolveGroup(90000005, byId, 'gl')).toBe(gl);
  expect(resolveGroup(90000005, (id) => (id === gl.id ? gl : undefined))).toBe(
    gl,
  );
  expect(resolveGroup(90000010, byId)).toBeUndefined();
  const label = withBaTitles({
    ...gl,
    story: 'Blue Archive Collection 90000',
    collectionId: 'original',
  });
  expect(label.collectionId).toBe('original');
  expect(label.collectionLocales?.en).toContain('Decagrammaton');
});

it('keeps routes in saved passages but leaves ordinary links independent', () => {
  const e = { ...story(90000005), acquisition: 'ba-live-v1' };
  const save = { ...startSave(e), route: 'main' as const };
  expect(parseSave(save)?.route).toBe('main');
  expect(parseSave({ ...save, route: 'invalid' })?.route).toBeUndefined();
  expect(readerUrl(e, save, 'main')).toBe('/read/ba/ba-jp-90000005?route=main');
  expect(readerUrl(e, save)).toBe('/read/ba/ba-jp-90000005');
  const compiled = {
    ...e,
    entryNodeId: '90000005:4',
    nodes: [{ id: '90000005:4', kind: 'end' }],
  } as Episode;
  expect(restorePassage(compiled, '90000005:0', null).frames[0].node).toBe(
    '90000005:4',
  );
  expect(() => restorePassage(compiled, '90000005:2', null)).toThrow();
});

it('advances over the post-battle group only when included in the chapter', () => {
  const chapter = story(10000040);
  expect(routePosition('chronology', chapter)?.next?.group).toBe(10000045);
  chapter.content = {
    format: 'ba-text-v1',
    url: '/chapter.json',
    count: 2,
    continuation: { group: 10000045, offset: 10 },
  };
  expect(routePosition('chronology', chapter)?.next?.group).toBe(10000050);
});
