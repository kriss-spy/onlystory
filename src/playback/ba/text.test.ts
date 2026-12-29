import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Episode, StoryNode } from '../../model';
import {
  advance,
  defaultPreferences,
  nodeOf,
  passageText,
  passageUrl,
  restorePassage,
  startSave,
} from '../../model';
import { baReadingPreferences, decodeBaChapter } from './text';

describe('BA chapter traversal', () => {
  function decode(...targets: (number | 'end' | number[])[]) {
    const text = { en: '', ja: '', 'zh-CN': '' };
    const base = {
      speaker: '',
      text,
      scene: { background: 'platform', actors: [] },
    };
    const nodes = targets.map((target, row) => ({
      ...base,
      id: `11000:${row}`,
      source: { script: '11000', row, contentId: 11000 },
      ...(Array.isArray(target)
        ? {
            kind: 'choice',
            choices: target.map((next, i) => ({
              id: String(i),
              label: text,
              next: `11000:${next}`,
            })),
          }
        : { kind: 'text', next: `11000:${target}` }),
    }));
    const chapter = {
      id: 'ba-jp-11000',
      version: 1,
      format: 'ba-text-v1',
      entryNodeId: '11000:0',
      nodes: [...nodes, { ...base, id: '11000:end', kind: 'end' }],
    };
    return decodeBaChapter(chapter, {
      id: chapter.id,
      entryNodeId: chapter.entryNodeId,
      content: { format: 'ba-text-v1', count: chapter.nodes.length },
    } as Episode);
  }

  it('falls back to Japanese for a missing translation without changing the reading preference', () => {
    const chapter = decode('end');
    chapter.textLocales = ['ja', 'en'];
    const preferred = { ...defaultPreferences, textLocale: 'zh-CN' as const };
    const node = chapter.nodes[0];
    node.text = { ja: 'こんにちは', en: 'Hello', 'zh-CN': '你好' };
    node.speakerLocales = { ja: 'リン', en: 'Rin', 'zh-CN': '凛' };
    expect(passageText(node, baReadingPreferences(chapter, preferred))).toEqual(
      {
        speaker: 'リン',
        text: 'こんにちは',
      },
    );
    expect(preferred.textLocale).toBe('zh-CN');
    chapter.textLocales.push('zh-CN');
    expect(passageText(node, baReadingPreferences(chapter, preferred))).toEqual(
      {
        speaker: '凛',
        text: '你好',
      },
    );
    expect(
      passageText(node, baReadingPreferences(chapter, defaultPreferences)),
    ).toEqual({
      speaker: 'Rin',
      text: 'Hello',
    });
  });

  it('allows sibling branches to rejoin at a shared passage', () => {
    expect(decode([1, 2], 3, 3, 'end').nodes).toHaveLength(5);
  });

  it('rejects a back edge on a later branch even after reaching the end', () => {
    expect(() => decode([1, 2], 'end', 0)).toThrow('control-flow cycle');
    expect(() => decode(0)).toThrow('control-flow cycle');
  });

  it('validates targets before reporting unreachable passages', () => {
    expect(() => decode('end', 9)).toThrow('Invalid BA passage target');
    expect(() => decode([1, 9], 'end')).toThrow('Invalid BA choice targets');
    expect(() => decode('end', 'end')).toThrow('unreachable passages');
  });
});

const fixture = <T>(path: string): T | undefined =>
  existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
const chapter = fixture<{ id: string; nodes: StoryNode[] }>(
  'public/private/ba-jp/11000/chapter.json',
);
const episode = fixture<Episode[]>('src/generated/ba-stories.json')?.find(
  (entry) => entry.id === chapter?.id,
)!;
const input = () => structuredClone(chapter!);
describe.skipIf(!chapter || !episode)('real BA prologue chapter', () => {
  it('accepts resolved JP event movie nodes and rejects external movie sources', () => {
    const value = input();
    const node = value.nodes.find(
      (entry) => entry.kind === 'text',
    )! as unknown as StoryNode;
    node.kind = 'video';
    node.video = '/private/ba-jp/shared/media/video/Event_PV_10000.mp4';
    expect(() => decodeBaChapter(value, episode)).not.toThrow();
    node.video = 'https://example.com/video.mp4';
    expect(() => decodeBaChapter(value, episode)).toThrow('invalid passage');
  });
  it('accepts scoped event/shared voice files and rejects traversal or external URLs', () => {
    for (const voice of [
      '/private/ba-jp/10000005/media/voice/line.ogg',
      '/private/ba-jp/shared/media/voice/line_1.ogg',
    ]) {
      const value = input();
      value.nodes.find((node) => node.kind === 'text')!.voice = voice;
      expect(() => decodeBaChapter(value, episode)).not.toThrow();
    }
    for (const voice of [
      'https://example.com/line.ogg',
      '/private/ba-jp/shared/media/voice/../line.ogg',
      '/private/ba-jp/shared/media/voice/line.ogg?next=other',
    ]) {
      const value = input();
      value.nodes.find((node) => node.kind === 'text')!.voice = voice;
      expect(() => decodeBaChapter(value, episode)).toThrow('invalid passage');
    }
  });
  it('keeps both response routes distinct and restores deep links through each choice', () => {
    const decoded = decodeBaChapter(input(), episode);
    for (const option of ['s1', 's2']) {
      let save = startSave(decoded);
      while (nodeOf(decoded, save).id !== '11000:190') {
        const node = nodeOf(decoded, save);
        save = advance(
          decoded,
          save,
          node.kind === 'choice' ? node.choices![0].id : undefined,
        );
      }
      save = advance(decoded, save, option);
      expect(nodeOf(decoded, save).id).toBe(
        option === 's1' ? '11000:191' : '11000:192',
      );
      const url = new URL(passageUrl(decoded, save), 'http://localhost');
      expect(
        restorePassage(
          decoded,
          url.searchParams.get('line')!,
          url.searchParams.get('choices'),
        ).frames,
      ).toEqual(save.frames);
      save = advance(decoded, save);
      expect(nodeOf(decoded, save).id).toBe('11000:194');
    }
    expect(decoded.nodes.filter((n) => n.kind === 'choice')).toHaveLength(7);
    expect(decoded.assets).toContain('/private/ba-jp/11000/source.json');
  });
  it('uses the BA name token and a BA default without mutating source text', () => {
    const node = decodeBaChapter(input(), episode).nodes.find((n) =>
      n.text.ja?.includes('[USERNAME]'),
    )!;
    expect(
      passageText(node, { ...defaultPreferences, textLocale: 'ja' }).text,
    ).toContain('プレイヤー');
    expect(
      passageText(node, { ...defaultPreferences, textLocale: 'en' }).text,
    ).toContain('Sensei');
    expect(passageText(node, defaultPreferences).text).not.toContain('指挥官');
    expect(
      passageText(node, { ...defaultPreferences, playerName: '$&' }).text,
    ).toContain('$&');
    expect(node.text.ja).toContain('[USERNAME]');
  });
  it('rejects mismatched identity, missing passages, broken choices and unreachable data', () => {
    const wrongId = input();
    wrongId.id = 'ba-jp-other';
    expect(() => decodeBaChapter(wrongId, episode)).toThrow('version');
    const missing = input();
    missing.nodes.pop();
    expect(() => decodeBaChapter(missing, episode)).toThrow('version');
    const badChoice = input();
    badChoice.nodes.find((n) => n.kind === 'choice')!.choices![0].next =
      'missing';
    expect(() => decodeBaChapter(badChoice, episode)).toThrow('choice');
    const unreachable = input();
    unreachable.nodes[0].next = '11000:end';
    expect(() => decodeBaChapter(unreachable, episode)).toThrow('unreachable');
  });
});
