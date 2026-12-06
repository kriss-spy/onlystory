import { zlibSync } from 'fflate';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const IHDR_TAG = new Uint8Array([73, 72, 68, 82]);
const IDAT_TAG = new Uint8Array([73, 68, 65, 84]);
const IEND_TAG = new Uint8Array([73, 69, 78, 68]);
const EMPTY_BYTES = new Uint8Array(0);

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Detect premultiplied-alpha additive pixels (alpha === 0 with non-zero RGB).
 * Canvas 2D putImageData premultiplies RGBA on upload, which would clear RGB on
 * alpha-zero pixels; those textures fall back to exact lossless JS PNG encoding.
 */
export function hasZeroAlphaColor(rgba) {
  if ((rgba.byteOffset & 3) === 0 && (rgba.byteLength & 3) === 0) {
    const pixels = new Uint32Array(
      rgba.buffer,
      rgba.byteOffset,
      rgba.byteLength >>> 2,
    );
    const alphaMask = LITTLE_ENDIAN ? 0xff000000 : 0x000000ff;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      if ((p & alphaMask) === 0 && p !== 0) return true;
    }
    return false;
  }
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0 && (rgba[i] | rgba[i + 1] | rgba[i + 2]) !== 0)
      return true;
  }
  return false;
}

function makeChunk(tag, body) {
  const result = new Uint8Array(body.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, body.length);
  result.set(tag, 4);
  if (body.length) result.set(body, 8);
  view.setUint32(result.length - 4, crc32(result, 4, result.length - 4));
  return result;
}

const IEND_CHUNK = makeChunk(IEND_TAG, EMPTY_BYTES);

export function encodePngFallback(rgba, width, height, level = 1) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type

  const stride = width * 4;
  const rowStride = stride + 1;
  const rows = new Uint8Array(rowStride * height);
  for (let y = 0; y < height; y++) {
    rows.set(rgba.subarray(y * stride, (y + 1) * stride), y * rowStride + 1);
  }

  const ihdrChunk = makeChunk(IHDR_TAG, ihdr);
  const idatChunk = makeChunk(IDAT_TAG, zlibSync(rows, { level }));
  const result = new Uint8Array(
    PNG_SIGNATURE.length +
      ihdrChunk.length +
      idatChunk.length +
      IEND_CHUNK.length,
  );
  let at = 0;
  result.set(PNG_SIGNATURE, at);
  at += PNG_SIGNATURE.length;
  result.set(ihdrChunk, at);
  at += ihdrChunk.length;
  result.set(idatChunk, at);
  at += idatChunk.length;
  result.set(IEND_CHUNK, at);
  return result;
}

let sharedCanvas = null;
let sharedCtx = null;

export async function encodePngOffscreen(rgba, width, height) {
  if (
    typeof OffscreenCanvas === 'undefined' ||
    typeof ImageData === 'undefined' ||
    typeof OffscreenCanvas.prototype?.convertToBlob !== 'function'
  )
    return null;
  if (!sharedCanvas) {
    sharedCanvas = new OffscreenCanvas(width, height);
    sharedCtx = sharedCanvas.getContext('2d');
    if (!sharedCtx) {
      sharedCanvas = null;
      return null;
    }
  } else if (sharedCanvas.width !== width || sharedCanvas.height !== height) {
    sharedCanvas.width = width;
    sharedCanvas.height = height;
  }
  const clamped =
    typeof SharedArrayBuffer !== 'undefined' &&
    rgba.buffer instanceof SharedArrayBuffer
      ? new Uint8ClampedArray(rgba)
      : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  sharedCtx.putImageData(new ImageData(clamped, width, height), 0, 0);
  const blob = await sharedCanvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function encodePng(rgba, width, height) {
  if (!hasZeroAlphaColor(rgba)) {
    try {
      const native = await encodePngOffscreen(rgba, width, height);
      if (native) return native;
    } catch {
      // Fall back to fast JS encoder if OffscreenCanvas encoding fails.
    }
  }
  return encodePngFallback(rgba, width, height);
}
