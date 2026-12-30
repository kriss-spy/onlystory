import { describe, expect, it } from 'vitest';
import { episodes } from './fixtures';
import {
  advance,
  canFastForward,
  emptyData,
  isRead,
  mergeData,
  nodeOf,
  parseData,
  passageUrl,
  restorePassage,
  resumeSave,
  rewind,
  readingPath,
  saveProgress,
  setReadStatus,
  startSave,
  type Episode,
  type ReadingSave,
  type StoryNode,
} from './model';

const episode = episodes[0];
const decision = () => advance(episode, advance(episode, startSave(episode)));

function gfl1Variants(): Episode {
  const source = (
    id: string,
    row: number,
    kind: StoryNode['kind'] = 'text',
  ): StoryNode => ({
    id,
    kind,
    speaker: '',
    text: { en: `Source row ${row}`, 'zh-CN': `Source row ${row}` },
    scene: { background: 'platform', actors: [] },
    ...(kind !== 'end'
      ? { source: { script: 'story', row, contentId: 0, index: row - 1 } }
      : {}),
  });
  return {
    ...episode,
    id: 'gfl1-story',
    game: 'gfl1',
    entryNodeId: 'story:1',
    renderer: { id: 'gfl1', payload: {} },
    nodes: [
      {
        ...source('story:1', 1, 'choice'),
        choices: [
          {
            id: 'left',
            label: { en: 'Left', 'zh-CN': 'Left' },
            next: 'story:2',
          },
          {
            id: 'right',
            label: { en: 'Right', 'zh-CN': 'Right' },
            next: 'story:3',
          },
        ],
      },
      { ...source('story:2', 2), next: 'story:4' },
      { ...source('story:3', 3), next: 'story:4:state-1' },
      {
        ...source('story:4', 4, 'choice'),
        choices: [
          {
            id: 'done',
            label: { en: 'Done', 'zh-CN': 'Done' },
            next: 'story:end',
          },
        ],
      },
      {
        ...source('story:4:state-1', 4, 'choice'),
        choices: [
          {
            id: 'done',
            label: { en: 'Done', 'zh-CN': 'Done' },
            next: 'story:end:state-1',
          },
        ],
      },
      source('story:end', 5, 'end'),
      source('story:end:state-1', 5, 'end'),
    ],
  };
}

describe('GFL1 source aliases', () => {
  it('matches interactive visits across retries with separate canonical and variant answers', () => {
    const story = gfl1Variants();
    story.nodes[3].choices!.push({
      id: 'retry',
      label: { en: 'Retry', 'zh-CN': 'Retry' },
      next: 'story:1',
    });
    let save = startSave(story);
    for (const route of ['left', 'left', 'right']) {
      for (const answer of [
        route,
        undefined,
        route === 'left' ? 'retry' : 'done',
      ]) {
        save = advance(story, save, answer);
        const { searchParams } = new URL(
          passageUrl(story, save),
          'http://localhost',
        );
        const restored = restorePassage(
          story,
          searchParams.get('line')!,
          searchParams.get('choices'),
        );
        expect(restored).toEqual({ ...save, updatedAt: restored.updatedAt });
        expect(resumeSave(story, structuredClone(save))).toEqual(save);
      }
    }
    expect(save.completed).toBe(true);
    expect(save.frames.at(-1)?.answers).toEqual({
      'story:1': 'right',
      'story:4': 'retry',
      'story:4:state-1': 'done',
    });
    // A scalar answer may repeat while other choices consume queued visits.
    expect(
      restorePassage(
        story,
        'story:end',
        JSON.stringify({
          'story:1': ['left', 'left', 'right'],
          'story:4': 'retry',
          'story:4:state-1': ['done'],
        }),
      ).frames,
    ).toEqual(save.frames);
  });

  it('recognizes canonical frames even when only compiled variants exist', () => {
    const current = gfl1Variants();
    current.entryNodeId = 'story:4:state-1';
    current.nodes = current.nodes.filter((node) =>
      node.id.endsWith(':state-1'),
    );
    const saved: ReadingSave = {
      ...startSave(current),
      frames: [
        { node: 'story:4', answers: {} },
        { node: 'story:end', answers: { 'story:4': 'done' } },
      ],
      seen: ['story:4', 'story:4:state-1', 'removed'],
    };
    const restored = restorePassage(current, 'story:end', '{"story:4":"done"}');
    expect(resumeSave(current, saved)).toEqual({
      ...restored,
      updatedAt: saved.updatedAt,
    });
    expect(restored.seen).toEqual(['story:4:state-1']);
    expect(() =>
      resumeSave(current, {
        ...saved,
        frames: [{ node: 'story:4:state-2', answers: {} }],
      }),
    ).toThrow('unavailable');
  });

  it('restores canonical source rows and end cards on the selected variant while exact clone links remain exact', () => {
    const current = gfl1Variants();
    expect(
      restorePassage(current, 'story:4', '{"story:1":"right"}').frames.at(-1)
        ?.node,
    ).toBe('story:4:state-1');
    expect(
      restorePassage(
        current,
        'story:end',
        '{"story:1":"right","story:4":"done"}',
      ).frames.at(-1)?.node,
    ).toBe('story:end:state-1');
    expect(
      restorePassage(
        current,
        'story:4:state-1',
        '{"story:1":"right"}',
      ).frames.at(-1)?.node,
    ).toBe('story:4:state-1');
    expect(() =>
      restorePassage(current, 'story:4:state-1', '{"story:1":"left"}'),
    ).toThrow('unavailable');
    expect(() =>
      restorePassage(current, 'story:2', '{"story:1":"right"}'),
    ).toThrow('unavailable');
    expect(() =>
      restorePassage(
        { ...current, game: 'gfl2' },
        'story:4',
        '{"story:1":"right"}',
      ),
    ).toThrow('unavailable');
  });

  it('replays old canonical save frames and choice keys into reached variants without skipping rows', () => {
    const current = gfl1Variants();
    let old = startSave(current);
    old = {
      ...old,
      frames: [
        { node: 'story:1', answers: {} },
        { node: 'story:3', answers: { 'story:1': 'right' } },
        { node: 'story:4', answers: { 'story:1': 'right' } },
        {
          node: 'story:end',
          answers: { 'story:1': 'right', 'story:4': 'done' },
        },
      ],
      seen: ['story:1', 'story:3', 'story:4'],
      videoTime: 1.5,
    };
    const migrated = resumeSave(current, old);
    expect(migrated.frames.map((frame) => frame.node)).toEqual([
      'story:1',
      'story:3',
      'story:4:state-1',
      'story:end:state-1',
    ]);
    expect(migrated.frames.at(-1)?.answers).toEqual({
      'story:1': 'right',
      'story:4:state-1': 'done',
    });
    expect(migrated.seen).toContain('story:4:state-1');
    expect(migrated.completed).toBe(true);
    expect(migrated.videoTime).toBe(1.5);
    expect(old.frames.at(-1)?.node).toBe('story:end');
    expect(resumeSave(current, migrated).frames).toEqual(migrated.frames);
    const url = new URL(passageUrl(current, migrated), 'http://localhost');
    expect(
      restorePassage(
        current,
        url.searchParams.get('line')!,
        url.searchParams.get('choices'),
      ).frames,
    ).toEqual(migrated.frames);
    expect(() =>
      resumeSave(current, {
        ...old,
        frames: old.frames.filter((_, index) => index !== 1),
      }),
    ).toThrow('no longer matches');
    expect(() =>
      resumeSave(current, {
        ...old,
        frames: old.frames.map((frame, index) =>
          index === 1 ? { ...frame, node: 'story:2' } : frame,
        ),
      }),
    ).toThrow('no longer matches');
    expect(() =>
      resumeSave(current, {
        ...old,
        frames: old.frames.map((frame) => ({
          ...frame,
          answers: { ...frame.answers, unvisited: 'done' },
        })),
      }),
    ).toThrow('no longer matches');
  });

  it('round-trips wrong, wrong, correct quiz visits in copied links and saved progress', () => {
    const current = gfl1Variants();
    current.entryNodeId = 'story:4';
    current.nodes = [
      {
        ...current.nodes[3],
        choices: [
          {
            id: 'wrong',
            label: { en: 'Wrong', 'zh-CN': 'Wrong' },
            next: 'story:5',
          },
          {
            id: 'correct',
            label: { en: 'Correct', 'zh-CN': 'Correct' },
            next: 'story:end',
          },
        ],
      },
      {
        ...current.nodes[1],
        id: 'story:5',
        source: { script: 'story', row: 5, contentId: 0, index: 4 },
        next: 'story:4:retry',
      },
      {
        ...current.nodes[3],
        id: 'story:4:retry',
        choices: [
          {
            id: 'wrong',
            label: { en: 'Wrong', 'zh-CN': 'Wrong' },
            next: 'story:5:state-1',
          },
          {
            id: 'correct',
            label: { en: 'Correct', 'zh-CN': 'Correct' },
            next: 'story:end:state-1',
          },
        ],
      },
      {
        ...current.nodes[1],
        id: 'story:5:state-1',
        source: { script: 'story', row: 5, contentId: 0, index: 4 },
        next: 'story:4:retry',
      },
      current.nodes[5],
      current.nodes[6],
    ];
    let save = startSave(current);
    save = advance(current, advance(current, save, 'wrong'));
    save = advance(current, advance(current, save, 'wrong'));
    save = advance(current, save, 'correct');
    const url = new URL(passageUrl(current, save), 'http://localhost');
    expect(JSON.parse(url.searchParams.get('choices')!)).toEqual({
      'story:4': ['wrong'],
      'story:4:retry': ['wrong', 'correct'],
    });
    expect(
      restorePassage(current, 'story:end', url.searchParams.get('choices'))
        .frames,
    ).toEqual(save.frames);
    expect(
      restorePassage(
        current,
        'story:end:state-1',
        url.searchParams.get('choices'),
      ).frames,
    ).toEqual(save.frames);
    expect(
      restorePassage(
        current,
        'story:end',
        '{"story:4":["wrong","wrong","correct"]}',
      ).frames,
    ).toEqual(save.frames);
    expect(resumeSave(current, save).frames).toEqual(save.frames);
    const legacy = {
      ...save,
      frames: save.frames.map((frame) => ({
        ...frame,
        node: frame.node.replace(/:retry|:state-1/g, ''),
        answers: Object.fromEntries(
          Object.entries(frame.answers).map(([key, answer]) => [
            key.replace(/:retry|:state-1/g, ''),
            answer,
          ]),
        ),
      })),
    };
    expect(resumeSave(current, legacy).frames).toEqual(save.frames);
    expect(() =>
      restorePassage(current, 'story:end', '{"story:4":["wrong","wrong"]}'),
    ).toThrow('unavailable');
  });
});

describe('branch-aware reading', () => {
  it('indexes a long story once per replay, including seen history', () => {
    // Count ID reads instead of relying on a wall-clock threshold in CI.
    let reads = 0;
    const count = 300;
    const nodes = Array.from({ length: count }, (_, i): StoryNode => ({
      ...episode.nodes[0],
      get id() {
        reads++;
        return String(i);
      },
      kind: i === count - 1 ? 'end' : 'text',
      next: String(i + 1),
    }));
    const story = { ...episode, nodes, entryNodeId: '0' };
    const first = restorePassage(story, '0', null);
    expect(resumeSave(story, first)).toEqual(first);
    expect(reads).toBeLessThan(count);
    const save = restorePassage(story, String(count - 1), null);
    expect(save.frames).toHaveLength(count);
    expect(save.seen).toHaveLength(count - 1);
    expect(save.completed).toBe(true);
    expect(reads).toBeLessThan(20 * count);
    reads = 0;
    expect(resumeSave(story, save)).toEqual(save);
    expect(reads).toBeLessThan(20 * count);
    nodes[1] = { ...nodes[1], next: 'missing' };
    expect(() => restorePassage(story, '2', null)).toThrow('unavailable');
    expect(() => resumeSave(story, save)).toThrow('no longer matches');
  });

  it('keeps interactive saves unchanged when a choice is invalid or its target is missing', () => {
    const story = structuredClone(episode);
    const save: ReadingSave = {
      ...decision(),
      videoTime: 4,
      route: 'chronology',
    };
    const before = structuredClone(save);
    story.nodes = story.nodes.filter((node) => node.id !== 'follow');
    expect(advance(story, save, 'unknown')).toBe(save);
    expect(advance(story, save, 'follow')).toBe(save);
    expect(() =>
      restorePassage(story, 'follow', '{"decision":"follow"}'),
    ).toThrow('unavailable');
    const next = advance(story, save, 'listen');
    expect(next).toEqual({
      ...before,
      frames: [
        ...before.frames,
        { node: 'listen', answers: { decision: 'listen' } },
      ],
      seen: [...before.seen, 'decision'],
      videoTime: 0,
      updatedAt: next.updatedAt,
    });
    expect(save).toEqual(before);
  });

  it('requires every retry in a link and rejects cycles with no new answers', () => {
    const looping = structuredClone(episode);
    looping.nodes.find((n) => n.id === 'follow')!.next = 'decision';
    const save = restorePassage(
      looping,
      'decision',
      '{"decision":["follow","follow"]}',
    );
    expect(save.frames.filter((f) => f.node === 'decision')).toHaveLength(3);
    expect(save.seen).toEqual(['arrival', 'signal', 'decision', 'follow']);
    expect(() =>
      restorePassage(looping, 'listen', '{"decision":"follow"}'),
    ).toThrow('unavailable');
    expect(() =>
      restorePassage(
        looping,
        'decision',
        '{"decision":["follow"],"unused":["a"]}',
      ),
    ).toThrow('unavailable');
  });

  it('checks intermediate answer snapshots and keeps the input save untouched', () => {
    const save = {
      ...restorePassage(episode, 'morning', '{"decision":"follow"}'),
      seen: ['arrival', 'removed', 'listen'],
      route: 'chronology' as const,
      completed: false,
      videoTime: 12,
    };
    const before = structuredClone(save);
    expect(resumeSave(episode, save)).toEqual({
      ...before,
      seen: ['arrival', 'listen'],
      completed: true,
    });
    expect(save).toEqual(before);
    const changed = {
      ...save,
      frames: save.frames.map((frame) =>
        frame.node === 'system'
          ? { ...frame, answers: { ...frame.answers, decision: 'listen' } }
          : frame,
      ),
    };
    expect(() => resumeSave(episode, changed)).toThrow('no longer matches');
  });

  it('resumes a repeated choice using the saved answers at each visit', () => {
    const looping = structuredClone(episode);
    looping.nodes.find((n) => n.id === 'follow')!.next = 'decision';
    let save = advance(looping, advance(looping, startSave(looping)));
    save = advance(looping, save, 'follow');
    save = advance(looping, save);
    save = advance(looping, save, 'listen');
    expect(resumeSave(looping, save).frames).toEqual(save.frames);
    expect(save.frames.filter((f) => f.node === 'decision')).toHaveLength(2);
    const url = new URL(passageUrl(looping, save), 'http://localhost');
    expect(
      restorePassage(
        looping,
        url.searchParams.get('line')!,
        url.searchParams.get('choices'),
      ).frames,
    ).toEqual(save.frames);
  });
  it('rewinds the active path before taking another branch, while retaining read history', () => {
    const followed = advance(episode, advance(episode, decision(), 'follow'));
    const beforeChoice = rewind(followed, 2);
    const listened = advance(episode, beforeChoice, 'listen');
    expect(listened.frames.map((f) => f.node)).toEqual([
      'arrival',
      'signal',
      'decision',
      'listen',
    ]);
    expect(listened.frames.at(-1)?.answers).toEqual({ decision: 'listen' });
    expect(listened.seen).toContain('follow');
    expect(followed.frames.at(-1)?.answers).toEqual({ decision: 'follow' });
  });
  it('restores the same branch in another tab from its URL', () => {
    const saved = advance(episode, advance(episode, decision(), 'follow'));
    const url = new URL(passageUrl(episode, saved), 'http://localhost');
    const restored = restorePassage(
      episode,
      url.searchParams.get('line')!,
      url.searchParams.get('choices'),
    );
    expect(restored.frames).toEqual(saved.frames);
    expect(() =>
      restorePassage(episode, 'follow', '{"decision":"listen"}'),
    ).toThrow('unavailable');
    expect(() => restorePassage(episode, 'follow', '[]')).toThrow('invalid');
  });
  it('fast-forwards unread text but requires answers and stops at unsupported scenes', () => {
    const save = decision();
    expect(advance(episode, save)).toBe(save);
    expect(canFastForward(nodeOf(episode, save))).toBe(false);
    const gapEpisode = episodes.find((e) => e.id === 'gfl1-3')!;
    const gap = restorePassage(gapEpisode, 'gap', '{"decision":"listen"}');
    expect(advance(gapEpisode, gap)).toBe(gap);
    expect(canFastForward(nodeOf(gapEpisode, gap))).toBe(false);
    const start = startSave(episode);
    expect(canFastForward(nodeOf(episode, start))).toBe(true);
  });
  it('offers only reachable seek positions without answering choices or crossing archive gaps', () => {
    expect(readingPath(episode, {}).map((frame) => frame.node)).toEqual([
      'arrival',
      'signal',
      'decision',
    ]);
    const path = readingPath(episode, { decision: 'follow' });
    expect(path.map((frame) => frame.node)).toContain('follow');
    expect(path.map((frame) => frame.node)).not.toContain('listen');
    for (const frame of path) {
      expect(
        restorePassage(
          episode,
          frame.node,
          JSON.stringify(frame.answers),
        ).frames.at(-1),
      ).toEqual(frame);
    }
    expect(path[1].answers).toEqual({});
    const gapEpisode = episodes.find((e) => e.id === 'gfl1-3')!;
    expect(readingPath(gapEpisode, { decision: 'listen' }).at(-1)?.node).toBe(
      'gap',
    );
  });
  it('keeps changed or missing saved paths out of the reader', () => {
    const save = decision();
    expect(resumeSave(episode, save).frames).toEqual(save.frames);
    expect(() =>
      resumeSave(episode, {
        ...save,
        frames: [{ node: 'removed', answers: {} }],
      }),
    ).toThrow('unavailable');
    expect(() =>
      resumeSave(episode, { ...save, frames: [save.frames.at(-1)!] }),
    ).toThrow('no longer matches');
  });
});

describe('catalog read status', () => {
  it('marks a batch without creating or moving saved passages', () => {
    const initial = emptyData();
    initial.saves[episode.id] = decision();
    const marked = setReadStatus(initial, [episode, episodes[1]], true, 10);
    expect(marked.saves).toBe(initial.saves);
    expect(isRead(initial, episode)).toBe(false);
    const restored = parseData(JSON.parse(JSON.stringify(marked)));
    expect(isRead(restored, episode)).toBe(true);
    expect(isRead(restored, episodes[1])).toBe(true);
    expect(restored.saves).toEqual(initial.saves);
    const newer = setReadStatus(restored, [episode], false, 20);
    expect(isRead(mergeData(newer, restored), episode)).toBe(false);
    expect(isRead(mergeData(restored, newer), episode)).toBe(false);
    expect(isRead(newer, episodes[1])).toBe(true);
  });

  it('migrates finished saves, respects unread on reopen and marks a new finish read', () => {
    const completed = restorePassage(
      episode,
      'morning',
      '{"decision":"listen"}',
    );
    const finishedAt = Date.parse(completed.updatedAt);
    const legacy = parseData({
      version: 1,
      saves: { [episode.id]: completed },
      readStatus: { [episode.id]: { read: 'false', updatedAt: 1 } },
    });
    expect(isRead(legacy, episode)).toBe(true);
    const unread = setReadStatus(legacy, [episode], false, finishedAt + 10);
    const reopened = saveProgress(
      parseData(unread),
      completed,
      finishedAt + 20,
    );
    expect(isRead(reopened, episode)).toBe(false);
    expect(isRead(mergeData(reopened, legacy), episode)).toBe(false);
    const reading = saveProgress(reopened, decision(), finishedAt + 30);
    expect(isRead(reading, episode)).toBe(false);
    const finished = saveProgress(reading, completed, finishedAt + 40);
    expect(isRead(finished, episode)).toBe(true);
    const rereading = saveProgress(
      finished,
      startSave(episode),
      finishedAt + 50,
    );
    expect(isRead(rereading, episode)).toBe(true);
  });
});

describe('portable progress', () => {
  it('preserves voice language and migrates old sample voice preferences', () => {
    const load = (preferences: object) =>
      parseData({ version: 1, preferences }).preferences;
    expect(load({ voice: 'ja' }).voice).toBe('ja');
    expect(load({ voice: 'en' }).voice).toBe('zh-CN');
    expect(load({ voice: 'off', voiceVolume: 0.8 })).toMatchObject({
      voice: 'zh-CN',
      voiceVolume: 0,
    });
  });
  it('rejects unknown formats and bounds imported preferences', () => {
    expect(() => parseData({ version: 2 })).toThrow('supported');
    const parsed = parseData({
      version: 1,
      preferences: { theme: 'nonsense', fontSize: 900, musicVolume: -5 },
      saves: { broken: { frames: [] } },
    });
    expect(parsed.preferences).toMatchObject({
      theme: 'system',
      fontSize: 32,
      musicVolume: 0,
    });
    expect(parsed.saves).toEqual({});
  });
  it('merges bookmarks and newer progress without importing device installation claims', () => {
    const current = emptyData();
    const imported = emptyData();
    current.saves[episode.id] = {
      ...decision(),
      updatedAt: '2026-10-15T12:00:00Z',
    };
    imported.saves[episode.id] = {
      ...startSave(episode),
      updatedAt: '2026-10-14T12:00:00Z',
    };
    imported.preferences.theme = 'dark';
    imported.installed['gfl2-2'] = true;
    current.installed[episode.id] = false;
    imported.bookmarks = [
      {
        id: 'point',
        episodeId: episode.id,
        label: 'A branch',
        snapshot: decision(),
        createdAt: '2026-10-15T12:00:00Z',
      },
    ];
    const merged = mergeData(
      current,
      parseData(JSON.parse(JSON.stringify(imported))),
    );
    expect(merged.saves[episode.id].frames).toHaveLength(3);
    expect(merged.bookmarks).toHaveLength(1);
    expect(merged.preferences.theme).toBe('dark');
    expect(merged.installed).toEqual({ [episode.id]: false });
    expect(mergeData(merged, imported).bookmarks).toHaveLength(1);
  });
  it('defaults autoSyncOnStartup to true and preserves it across parseData and mergeData', () => {
    const fresh = emptyData();
    expect(fresh.preferences.autoSyncOnStartup).toBe(true);

    // Upgrading an older backup without autoSyncOnStartup keeps the default (true)
    const upgraded = parseData({
      version: 1,
      preferences: { theme: 'dark' },
    });
    expect(upgraded.preferences.autoSyncOnStartup).toBe(true);

    // Explicitly disabled persists through serialization, parseData, and mergeData
    fresh.preferences.autoSyncOnStartup = false;
    const restored = parseData(JSON.parse(JSON.stringify(fresh)));
    expect(restored.preferences.autoSyncOnStartup).toBe(false);
    expect(mergeData(emptyData(), restored).preferences.autoSyncOnStartup).toBe(
      false,
    );

    // Invalid non-boolean values fall back to default (true)
    const invalid = parseData({
      version: 1,
      preferences: { autoSyncOnStartup: 'yes' },
    });
    expect(invalid.preferences.autoSyncOnStartup).toBe(true);
  });
});
