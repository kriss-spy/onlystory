import { expect, it } from 'vitest';
import { applyBaRow, initialBaState } from '../playback/ba/state';
import type { BaRow } from '../playback/ba/types';
import {
  mergeEventRows,
  joinEventChapters,
  removeEmptyBaGroups,
} from './ba-event-chapters';
import type { BaLiveRecipe } from './user-catalog';
import type { Episode } from '../model';
import { episodes } from '../fixtures';

it('joins the post-battle script on a clean stage without shifting choice rows', () => {
  const first = [{ GroupId: 10059090, ScriptKr: '1;broker;05;...' }];
  const second = [
    { GroupId: 10059095, ScriptKr: '#wait;1000', BGName: 42, BGMId: 371 },
    { GroupId: 10059095, ScriptKr: '[s1] A\n[s2] B', SelectionGroup: 0 },
    { GroupId: 10059095, ScriptKr: '#na;A', SelectionGroup: 1 },
    { GroupId: 10059095, ScriptKr: '#na;B', SelectionGroup: 2 },
  ];
  const rows = mergeEventRows(first, second);
  expect(rows[0]).toEqual(first[0]);
  expect(rows.slice(2)).toEqual(
    second.slice(1).map((row) => ({ ...row, GroupId: 10059090 })),
  );
  expect(second[0].ScriptKr).toBe('#wait;1000');
  expect(rows[1].GroupId).toBe(10059090);
  expect(rows[1].ScriptKr).toContain('#wait;1000');
  const before = applyBaRow(initialBaState(), rows[0] as unknown as BaRow);
  expect(before.actors.broker.visible).toBe(true);
  const after = applyBaRow(before, rows[1] as unknown as BaRow);
  expect(after.actors.broker.visible).toBe(false);
  expect(after.background).toBe(42);
  expect(after.music).toBe(371);
});

function fixture(scripts: string[], unclassified = false) {
  const recipes: Record<string, BaLiveRecipe> = {};
  const cards = scripts.map((script, i): Episode => {
    const group = 10030000 + i * 5;
    const id = 'ba-gl-' + group;
    const contentUrl = '/private/ba-gl/' + group + '/chapter.json';
    const sceneUrl = '/private/ba-gl/' + group + '/scene.json';
    const title = script.includes('#title;') ? script.split(';')[1] : '';
    recipes[id] = {
      episodeId: id,
      region: 'gl',
      kind: 'ba-live',
      group,
      contentUrl,
      sceneUrl,
      cachedSource: {
        GroupId: group,
        content: [
          {
            GroupId: group,
            SelectionGroup: 0,
            ScriptKr: script,
            TextJp: title,
          },
        ],
      },
    };
    return {
      ...episodes[0],
      id,
      game: 'ba',
      category: unclassified ? 'Unclassified' : 'Event',
      collectionId: unclassified ? 'ba-gl-discovered-1' : 'ba-gl-event-832',
      title: title || 'Episode ' + (i + 1),
      order: i + 1,
      content: {
        url: contentUrl,
        sceneUrl,
        count: unclassified ? 0 : 1,
        format: 'ba-text-v1',
      },
    };
  });
  return { cards, recipes };
}

it('uses stage links for non-numbered chapters and keeps independently titled scripts', () => {
  const { cards, recipes } = fixture([
    '#title;戦い',
    '#wait;100',
    '#title;第2話',
    '#title;第3話',
    '#wait;100',
    '#wait;100',
  ]);
  const stagePairs = new Map([
    [10030000, 10030005],
    [10030010, 10030015],
    [10030020, 10030025],
  ]);
  const joined = joinEventChapters(cards, recipes, stagePairs);
  expect(joined.map((e) => e.title)).toEqual([
    '戦い',
    '第2話',
    '第3話',
    'イベントストーリー 4',
    'イベントストーリー 5',
  ]);
  expect(joined[0].content?.continuation).toEqual({
    group: 10030005,
    offset: 1,
  });
  expect(joinEventChapters(joined, recipes, stagePairs)).toBe(joined);
});
it('excludes only empty unmapped scripts and retains media and interactive scenes', async () => {
  const { cards, recipes } = fixture(
    ['#wait;200', '#video;opening', '#touch;cue', '#timelineNS;sequence'],
    true,
  );
  const skipped: string[] = [];
  const result = await removeEmptyBaGroups(cards, recipes, skipped);
  expect(result).toEqual(cards.slice(1));
  expect(skipped).toEqual([cards[0].id]);
  expect(recipes[cards[0].id]).toBeUndefined();
});

it('excludes empty selection shells and internal Global movie tests, retaining authored scenes', async () => {
  const { cards, recipes } = fixture(
    [
      '',
      '#na;영상 출력 테스트용 시나리오\n#video;opening',
      '#video;opening',
      '#video;opening',
    ],
    true,
  );
  const rows = cards.map((c) => recipes[c.id].cachedSource!.content[0]);
  rows[0].SelectionGroup = 1;
  for (const i of [1, 2, 3]) {
    const recipe = recipes[cards[i].id];
    recipe.group = 14;
    recipe.cachedSource!.GroupId = 14;
    rows[i].GroupId = 14;
  }
  rows[3].ScriptKr = rows[1].ScriptKr;
  rows[3].TextEn = 'Translated';
  expect(await removeEmptyBaGroups(cards, recipes)).toEqual(cards.slice(2));
});
