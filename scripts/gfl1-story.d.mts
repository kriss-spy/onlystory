import type { Gfl1Program } from '../src/playback/gfl1/story';

export interface Gfl1CompiledResult extends Gfl1Program {
  complete: boolean;
  sourceRows: number[];
  audit: Record<string, unknown>[];
}

export interface Gfl1ExtractedAssets {
  backgrounds?: Record<string, { name: string; url?: string; color?: string }>;
  portraits?: Record<string, ({ name: string; url: string } | null)[]>;
  audio?: Record<string, string>;
  sfx?: Record<string, string>;
  communication?: { frameUrl: string; markerUrl: string };
  gameplayBackgrounds?: Record<string, unknown>;
  shooting?: unknown;
  audioProvenance?: Record<string, unknown>[];
}

export function compileScript(
  script: string,
  source: string,
  extracted: Gfl1ExtractedAssets,
): Gfl1CompiledResult;
