export const regions: readonly ['jp', 'en', 'cn', 'tc', 'kr'];
export function assetBase(region: string): string;
export function safeAssetPath(path: string): string;
export function masterUrl(region: string, kind: 'unit' | 'event'): string;
export function catalogEntries(
  master: unknown[],
  region: string,
  kind: 'unit' | 'event',
): {
  id: string;
  region: string;
  kind: 'unit' | 'event';
  collection: string;
  chapterNo: number | null;
  episodeNo: number;
  title: string;
  label: string | null;
  scenarioId: string;
  path: string;
  metadata: {
    chapter: Record<string, unknown>;
    episode: Record<string, unknown>;
  };
}[];

export function decodeScenario(
  source: unknown,
  expectedId: string,
  options?: { sourceScenarioId?: string },
): {
  source: Record<string, unknown>;
  issues: unknown[];
  timeline: unknown[];
  dependencies: {
    kind: string;
    reference: string;
    candidatePath: string | null;
    locations: number[];
  }[];
};
