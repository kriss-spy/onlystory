import { expect, it } from 'vitest';
import { episodes } from './fixtures';
import {
  emptyData,
  markSeen,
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

it('reuses unchanged histories and accepts replacements with the same ID and timestamp', () => {
  let reads = 0;
  const original = startSave(episodes[0]);
  const saved = {
    ...original,
    get frames() {
      reads++;
      return original.frames;
    },
  };
  const first = saveProgress(emptyData(), saved, 1);
  serializeProfile(first);
  expect(reads).toBe(1);
  const second = saveProgress(first, startSave(episodes[1]), 2);
  serializeProfile(second);
  expect(reads).toBe(1);

  const replacement = { ...original, videoTime: 18 };
  const updated = saveProgress(second, replacement, 3);
  expect(serializeProfile(updated)).toBe(JSON.stringify(updated));
  expect(reads).toBe(1);
});
