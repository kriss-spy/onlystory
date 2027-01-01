export const glRoot: string;
export const jpRelease: string;
export const jpInfo: string;
export const jpSnapshot: { resourceBaseUrl: string; version: string };
export function baSqlCipherKeyUrl(region: 'jp' | 'gl'): string;
export function parseBaSqlCipherKey(bytes: Uint8Array): string;
export function isMissingBaMetadata(error: unknown): boolean;
export function pinnedDatabaseSha256(url: string): string | undefined;
export function readBaMetadata(
  url: string,
  readBytes: (url: string) => Promise<Uint8Array>,
  allowSnapshot?: boolean,
  signal?: AbortSignal,
): Promise<unknown>;
export function excelFromTableBytes(data: Uint8Array): {
  Name: string;
  Crc: number;
  Size: number;
};
