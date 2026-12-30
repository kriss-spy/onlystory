import { expect, it } from 'vitest';
import { episodes } from './fixtures';
import {
  emptyData,
  markSeen,
  mergeData,
  parseData,
  saveProgress,
  startSave,
} from './model';
import { serializeProfile } from './profile-json';

it('writes the same compact profile as JSON.stringify across edits and reloads', () => {
  const data = emptyData();
  data.installations = undefined;
  expect(serializeProfile(data)).toBe(JSON.stringify(data));

  const save = {
    ...startSave(episodes[0]),
    episodeId: '章"\\\n',
    frames: [{ node: 'a', answers: { 'b"': 'c\\d' } }],
  };
  const first = saveProgress(data, save, 1);
  const second = saveProgress(first, startSave(episodes[1]), 2);
  const seen = saveProgress(second, markSeen(save), 3);
  const loaded = parseData(JSON.parse(serializeProfile(seen)));
  const edited = {
    ...loaded,
    preferences: { ...loaded.preferences, playerName: '新しい名前' },
    installations: { x: { files: ['/file'], voices: [] } },
  };
  for (const profile of [first, second, seen, loaded, edited, first, data])
    expect(serializeProfile(profile)).toBe(JSON.stringify(profile));
});

it('includes in-place edits even when the episode ID and timestamp stay the same', () => {
  const save = startSave(episodes[0]);
  const data = saveProgress(emptyData(), save, 1);
  expect(serializeProfile(data)).toBe(JSON.stringify(data));
  save.frames[0].answers.choice = 'changed';
  save.seen.push(save.frames[0].node);
  save.videoTime = 18;
  expect(serializeProfile(data)).toBe(JSON.stringify(data));
});

it('preserves key order, escaped text and unknown JSON fields after a backup merge', () => {
  const save = startSave(episodes[0]);
  const current = saveProgress(emptyData(), save, 1);
  const backup = parseData(JSON.parse(serializeProfile(current)));
  const newer = backup.saves[save.episodeId];
  newer.updatedAt = new Date(Date.parse(save.updatedAt) + 1).toISOString();
  newer.videoTime = 42;
  const point = {
    id: 'point',
    episodeId: save.episodeId,
    label: '"saves":{}',
    snapshot: newer,
    createdAt: newer.updatedAt,
  };
  backup.bookmarks.push(point);
  backup.checkpoints.push(point);
  const merged = mergeData(current, backup);
  const profile = {
    ...merged,
    saves: {
      ...merged.saves,
      ['__proto__']: { ...save, episodeId: '__proto__' },
      '1': { ...save, episodeId: '1' },
      saves: { ...save, episodeId: 'saves' },
    },
    extra: { saves: [null, '雪', false] },
  };
  expect(serializeProfile(profile)).toBe(JSON.stringify(profile));
  const restored = parseData(JSON.parse(serializeProfile(merged)));
  expect(restored.saves[save.episodeId].videoTime).toBe(42);
  expect(restored.bookmarks).toEqual([point]);
  expect(restored.checkpoints).toEqual([point]);
});
