import type { BaOriginal, BaRecipe } from '../ba-catalog';
export interface ReusedBaFile {
  url: string;
  bytes: number;
  sha256: string;
}
export function requiredBaInputs(recipe: BaRecipe): Promise<BaOriginal[]>;
export function inspectBaOutputs(
  recipe: BaRecipe,
  alreadyReused?: ReusedBaFile[],
): Promise<{
  requiredInputs: BaOriginal[];
  reusedFiles: ReusedBaFile[];
}>;
