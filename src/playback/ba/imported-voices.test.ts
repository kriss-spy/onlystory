import { expect, it } from 'vitest';
import type { Episode, StoryNode } from '../../model';
import { baVoiceClips, baVoiceKey } from './imported-voices';
import { decodeBaChapter } from './text';

const passage: StoryNode = {
  id: '83300100100:0',
  kind: 'text',
  speaker: 'Test',
  scene: { background: 'platform', actors: [] },
  text: { en: 'Hello', 'zh-CN': '', ja: 'こんにちは' },
  source: { script: '83300100100', row: 0, index: 0, contentId: 83300100100 },
  next: '83300100100:end',
};

it('maps files to large group IDs and zero-based source rows, independent of language', () => {
  const clips = baVoiceClips([
    new File(['wav'], '83300100100_0.WAV'),
    new File(['mp3'], '11000_25.mp3'),
    new File(['ogg'], '11000_12.ogg'),
  ])!;
  expect(clips.get(baVoiceKey(passage)!)?.type).toBe('audio/wav');
  expect(clips.get('11000:25')?.type).toBe('audio/mpeg');
  expect(clips.get('11000:12')?.type).toBe('audio/ogg');
  expect(baVoiceKey({ ...passage, voice: 'official.ogg' })).toBeUndefined();
  expect(baVoiceKey({ ...passage, kind: 'choice' })).toBeUndefined();
  expect(
    baVoiceKey({ ...passage, scene: { ...passage.scene, autoAdvance: true } }),
  ).toBeUndefined();
});

it('rejects ambiguous selections, empty files and invalid filenames together', () => {
  const good = new File(['wav'], '11000_1.wav');
  for (const bad of [
    '11000_1.mp3',
    '11000_01.ogg',
    '11000_1.exe',
    '../11000_2.wav',
    '11000_-1.mp3',
  ]) {
    expect(baVoiceClips([good, new File(['bad'], bad)])).toBeUndefined();
  }
  expect(baVoiceClips([good, new File([], '11000_2.mp3')])).toBeUndefined();
});

it('accepts an official live voice only for its own group and keeps it ahead of local clips', () => {
  const episode = {
    id: 'ba-jp-83300100100',
    acquisition: 'ba-live-v1',
    entryNodeId: passage.id,
    content: { count: 2, sceneUrl: '/scene.json' },
  } as Episode;
  const chapter = {
    version: 1,
    format: 'ba-text-v1',
    id: episode.id,
    entryNodeId: passage.id,
    nodes: [
      {
        ...passage,
        voice: '/private/ba-live/83300100100/media/voice_JP_01.ogg',
      },
      { ...passage, id: passage.next!, kind: 'end', next: undefined },
    ],
  };
  expect(
    baVoiceKey(decodeBaChapter(chapter, episode).nodes[0]),
  ).toBeUndefined();
  expect(() =>
    decodeBaChapter(chapter, { ...episode, acquisition: undefined }),
  ).toThrow('invalid passage');
  for (const path of [
    '1/media/voice_JP_01.ogg',
    '83300100100/media/voice_../file.ogg',
    '83300100100/media/voice_01.ogg?foo',
  ]) {
    chapter.nodes[0].voice = '/private/ba-live/' + path;
    expect(() => decodeBaChapter(chapter, episode)).toThrow('invalid passage');
  }
});
