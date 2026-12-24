import type { BaOriginal, BaRecipe } from '../ba-catalog';
export interface ReusedBaFile {
  url: string;
  bytes: number;
  sha256: string;
}
export function requiredBaInputs(recipe: BaRecipe): Promise<BaOriginal[]>;
export function inspectBaOutputs<Input>(
  recipe: { inputs: Input[]; outputs: unknown[] },
  alreadyReused?: ReusedBaFile[],
): Promise<{
  requiredInputs: Input[];
  reusedFiles: ReusedBaFile[];
}>;
