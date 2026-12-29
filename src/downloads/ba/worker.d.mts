export function run(args: {
  jobId?: string;
  recipe: unknown;
  files: unknown[];
  unavailableInputs?: Set<number>;
  preverifiedReused?: { url: string; bytes: number; sha256: string }[];
  parallelWorkers?: number;
  tolerant?: boolean;
  onProgress?: (message: string, done: number, total: number) => void;
  onWritten?: (url: string) => void;
  runPoolTask?: (
    task: Record<string, unknown>,
    transfer?: Transferable[],
  ) => Promise<unknown>;
}): Promise<{
  elapsedMs: number;
  inputs: number;
  outputs: number;
  sourceRows: number;
  chapterNodes: number;
  choices: number;
  steps: number;
  models: number;
  audio: unknown[];
  files: { url: string; bytes: number; sha256: string }[];
  installationFiles: string[];
  coverage: unknown;
  warnings: unknown[];
  diagnostics?: { code: string; row?: number; detail: string }[];
}>;

export function processBundle(args: {
  payload: Uint8Array;
  targets: unknown[];
  tolerant?: boolean;
  encodeTexture?:
    | ((
        rgba: Uint8Array,
        width: number,
        height: number,
      ) => Promise<{ png: Uint8Array<ArrayBuffer>; sha256: string }>)
    | null;
  onWritten?: (url: string) => void;
  onOutputDone?: (file: { url: string; bytes: number; sha256: string }) => void;
}): Promise<{
  produced: { url: string; bytes: number; sha256: string }[];
  audio: unknown[];
  writtenKeys: string[];
  diagnostics?: { code: string; row?: number; detail: string }[];
}>;
