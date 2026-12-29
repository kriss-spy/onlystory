export const maxRussianBytes: number;
export function validRussianVersion(version: unknown): version is string;
export function russianReleases(): Promise<
  Array<{ version: string; bytes: number; sha256: string; url: string }>
>;
