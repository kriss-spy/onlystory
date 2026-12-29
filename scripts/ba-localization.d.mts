import type { StoryNode } from '../src/model';
type Source = { GroupId: number; content: Record<string, unknown>[] };
type Characters = { DataList: Record<string, unknown>[] };
export function liveEnglishCheck(
  characters: Characters,
): (source: Source) => boolean;
export function liveEnglishOverlayCheck(
  characters: Characters,
): (jpSource: Source, globalSource: Source) => string[] | undefined;
export function localizeBaChapter<T extends { nodes: StoryNode[] }>(
  chapter: T,
  source: Source,
  english: Source,
  characters: Characters,
): T & { rowLocales: { en: string[] } };
export interface BaChinese {
  text: string[];
  speakers: string[];
  captions?: string[];
}
export function matchBaChinese(
  source: Source,
  rows: Source['content'],
  names: Map<number, string>,
): BaChinese | undefined;
export function localizeBaChinese<T extends { nodes: StoryNode[] }>(
  chapter: T,
  source: Source,
  overlay: BaChinese,
): T & { rowLocales: { 'zh-CN': string[] } };
export function localizeBaRussian<T extends { nodes: StoryNode[] }>(
  chapter: T,
  rows: string[],
  name: (speaker: string) => string | undefined,
): T;
