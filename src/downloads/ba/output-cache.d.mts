import type { BaOriginal, BaRecipe } from '../ba-catalog';
export interface ReusedBaFile {
  url: string;
  bytes: number;
  sha256: string;
}
export interface BaEstimate {
  signal: AbortSignal;
  checks: Map<string, Promise<ReusedBaFile | null>>;
}
export function requiredBaInputs(
  recipe: BaRecipe,
  estimate?: BaEstimate,
): Promise<BaOriginal[]>;
export function inspectBaOutputs<Input>(
  recipe: { inputs: Input[]; outputs: unknown[] },
  alreadyReused?: ReusedBaFile[],
): Promise<{
  requiredInputs: Input[];
  reusedFiles: ReusedBaFile[];
}>;
