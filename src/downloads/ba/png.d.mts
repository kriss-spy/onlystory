export function crc32(bytes: Uint8Array, start?: number, end?: number): number;
export function hasZeroAlphaColor(rgba: Uint8Array): boolean;
export function encodePngFallback(
  rgba: Uint8Array,
  width: number,
  height: number,
  level?: number,
): Uint8Array<ArrayBuffer>;
export function encodePngOffscreen(
  rgba: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array<ArrayBuffer> | null>;
export function encodePng(
  rgba: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array<ArrayBuffer>>;
