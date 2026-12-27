import { expect, it } from 'vitest';
import { episodes } from '../fixtures';
import {
  emptyData,
  passageUrl,
  restorePassage,
  resumeSave,
  startSave,
  type Episode,
  type ReadingSave,
  type StoryNode,
} from '../model';
import { migrateContinuationProgress } from './ba-continuation-progress';

const id = 'ba-jp-10059030';
const oldId = 'ba-jp-10059035';
function node(row: number, next: string, choice?: string): StoryNode {
  return {
    id: '10059030:' + row,
    kind: choice ? 'choice' : 'text',
    speaker: '',
    text: { en: '', 'zh-CN': '' },
    scene: { background: 'platform', actors: [] },
    source: { row, contentId: 10059030, script: '10059030', index: row },
    ...(choice
      ? { choices: [{ id: choice, label: { en: '', 'zh-CN': '' }, next }] }
      : { next }),
  };
}
const episode: Episode = {
  ...episodes[0],
  game: 'ba',
  id,
  entryNodeId: '10059030:1',
  content: {
    format: 'ba-text-v1',
    url: '',
    count: 5,
    continuation: { group: 10059035, offset: 72 },
  },
  nodes: [
    node(1, '10059030:3', 's0'),
    node(3, '10059030:73'),
    node(73, '10059030:75', 's2'),
    node(75, '10059030:end'),
    { ...node(76, ''), id: '10059030:end', kind: 'end', source: undefined },
  ],
};
const first: ReadingSave = {
  ...startSave(episode),
  completed: true,
  frames: [
    { node: '10059030:1', answers: {} },
    { node: '10059030:3', answers: { '10059030:1': 's0' } },
    { node: '10059030:end', answers: { '10059030:1': 's0' } },
  ],
};
const second: ReadingSave = {
  ...startSave(episode),
  episodeId: oldId,
  frames: [
    { node: '10059035:1', answers: {} },
    { node: '10059035:3', answers: { '10059035:1': 's2' } },
  ],
  seen: ['10059035:1'],
};

it.each([true, false])(
  'restores the original continuation branch with opening completed = %s',
  (completed) => {
    const data = emptyData();
    if (completed) data.saves[id] = first;
    data.saves[oldId] = second;
    data.bookmarks.push({
      episodeId: oldId,
      snapshot: second,
      label: 'saved',
      id: 'b1',
      createdAt: second.updatedAt,
    });
    data.checkpoints = [...data.bookmarks];
    const migrated = migrateContinuationProgress(data, [episode]);
    const save = migrated.saves[id];
    expect(migrated.saves[oldId]).toBeUndefined();
    expect(migrated.bookmarks[0]).toMatchObject({
      episodeId: id,
      snapshot: save,
    });
    expect(migrated.checkpoints).toEqual(migrated.bookmarks);
    expect(save.seen).toEqual(['10059030:73']);
    expect(save.frames).toHaveLength(completed ? 4 : 2);
    expect(save.frames.at(-1)?.node).toBe('10059030:75');
    expect(resumeSave(episode, save)).toEqual(save);
    const url = new URL(passageUrl(episode, save), 'https://example.org');
    expect(
      restorePassage(
        episode,
        url.searchParams.get('line')!,
        url.searchParams.get('choices'),
      ).frames,
    ).toEqual(save.frames);
    expect(migrateContinuationProgress(migrated, [episode])).toBe(migrated);
  },
);

it('resumes a completed opening on its last passage before the continuation', () => {
  const data = emptyData();
  data.saves[id] = first;
  data.readStatus[id] = { read: true, updatedAt: 1 };
  const migrated = migrateContinuationProgress(data, [episode]);
  expect(migrated.readStatus[id]).toBeUndefined();
  expect(resumeSave(episode, migrated.saves[id])).toMatchObject({
    completed: false,
    frames: first.frames.slice(0, -1),
  });
  expect(migrateContinuationProgress(migrated, [episode])).toBe(migrated);
});

it('preserves an unfinished opening when the continuation has separate progress', () => {
  const data = emptyData();
  const partial = {
    ...first,
    completed: false,
    frames: first.frames.slice(0, 2),
  };
  data.saves[id] = partial;
  data.saves[oldId] = second;
  const migrated = migrateContinuationProgress(data, [episode]);
  expect(migrated.checkpoints[0].snapshot).toEqual(partial);
  expect(resumeSave(episode, migrated.saves[id]).frames[0].node).toBe(
    '10059030:73',
  );
});

it('does not count a standalone download as a complete chapter', () => {
  const data = emptyData();
  data.installed[oldId] = true;
  const migrated = migrateContinuationProgress(data, [
    {
      ...episode,
      dynamicSource: { kind: 'ba-live', discoveredAt: '2026-10-01' },
    },
  ]);
  expect(migrated.installed[oldId]).toBeUndefined();
  expect(migrated.installed[id]).toBeFalsy();
  expect(migrated.installations?.[id].repairPending).toBe(true);
});

it('migrates Global progress without touching the same JP group', () => {
  const data = emptyData();
  const global = { ...episode, id: 'ba-gl-10059030' };
  const oldGlobal = 'ba-gl-10059035';
  data.saves[oldId] = second;
  data.saves[oldGlobal] = { ...second, episodeId: oldGlobal };
  const migrated = migrateContinuationProgress(data, [global]);
  expect(migrated.saves[oldId]).toBe(second);
  expect(migrated.saves[oldGlobal]).toBeUndefined();
  expect(migrated.saves[global.id].episodeId).toBe(global.id);
  expect(
    resumeSave(global, migrated.saves[global.id]).frames.at(-1)?.node,
  ).toBe('10059030:75');
});
