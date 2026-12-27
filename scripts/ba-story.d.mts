import type { StoryNode } from '../src/model';

export function compileStory(
  source: { GroupId: number; content: Record<string, unknown>[] },
  characters?: { DataList: Record<string, unknown>[] },
  options?: { tolerant?: boolean },
): { id: string; entryNodeId: string; nodes: StoryNode[] };
