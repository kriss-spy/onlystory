import { expect, it } from 'vitest';
import {
  addChineseCaptions,
  captionLanguage,
  captionTimeline,
} from './cutscene';

it('switches complete cutscene subtitles without altering timing or the other tracks', () => {
  const original = [
    { start: 0, end: 1, ja: 'はい', en: 'Yes' },
    { start: 1, end: 2, ja: 'いいえ', en: 'No' },
  ];
  const cues = structuredClone(original);
  const assets = { cutsceneCaptions: { [captionTimeline]: cues } };
  addChineseCaptions(assets, ['是']);
  expect(cues).toEqual(original);
  expect(captionLanguage(cues, 'zh-CN')).toBe('ja');
  addChineseCaptions(assets, ['是', '  ']);
  expect(captionLanguage(cues, 'zh-CN')).toBe('ja');
  addChineseCaptions(assets, ['是', '否']);
  expect(cues).toEqual([
    { ...original[0], 'zh-CN': '是' },
    { ...original[1], 'zh-CN': '否' },
  ]);
  for (const locale of ['ja', 'en', 'zh-CN'] as const)
    expect(captionLanguage(cues, locale)).toBe(locale);
});
