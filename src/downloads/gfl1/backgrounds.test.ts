import { Buffer } from 'node:buffer';
import { load, type Texture2DData } from 'unity-asset-reader';
import { expect, it, vi } from 'vitest';
import { androidBackgrounds } from './backgrounds';

// Tiny Unity 2018 player archive. It has a catalog, a single RGBA pixel
// stored inline or in the sidecar, and a final block the chapter never uses.
function fixture(streamed: boolean) {
  const pixel = Buffer.from([11, 22, 33, 255]);
  const texture = Buffer.alloc(streamed ? 120 : 104);
  texture.writeUInt32LE(4, 0);
  texture.write('Hall', 4);
  for (const offset of [16, 20, 32, 44]) texture.writeUInt32LE(1, offset);
  texture.writeUInt32LE(4, 24);
  texture.writeUInt32LE(4, 28); // RGBA32
  if (streamed) {
    texture.writeUInt32LE(8, 88);
    texture.writeUInt32LE(pixel.length, 92);
    texture.writeUInt32LE(texture.write('archive:/A/A.resS', 100), 96);
  } else {
    texture.writeUInt32LE(pixel.length, 84);
    pixel.copy(texture, 88);
  }

  const catalog = Buffer.alloc(96);
  catalog.writeUInt32LE(1, 8);
  catalog.writeUInt32LE(catalog.write('a/hall.png', 16), 12);
  catalog.writeBigUInt64LE(2n, 40);

  // SerializedFile 17 with stripped type trees, and two object records.
  const metadata = Buffer.alloc(160);
  metadata.writeUInt32BE(140, 0);
  metadata.writeUInt32BE(metadata.length + catalog.length + texture.length, 4);
  metadata.writeUInt32BE(17, 8);
  metadata.writeUInt32BE(metadata.length, 12);
  let pos = 20 + metadata.write('2018.4.36f1\0', 20);
  pos = metadata.writeUInt32LE(13, pos) + 1;
  pos = metadata.writeUInt32LE(2, pos);
  for (const type of [142, 28]) pos = metadata.writeUInt32LE(type, pos) + 19;
  pos = (metadata.writeUInt32LE(2, pos) + 3) & ~3;
  for (const [id, offset, size] of [
    [1, 0, catalog.length],
    [2, catalog.length, texture.length],
  ]) {
    pos = metadata.writeBigUInt64LE(BigInt(id), pos);
    pos = metadata.writeUInt32LE(offset, pos);
    pos = metadata.writeUInt32LE(size, pos);
    pos = metadata.writeUInt32LE(id - 1, pos);
  }
  const primary = Buffer.concat([metadata, catalog, texture]);
  const sidecar = Buffer.alloc(32);
  pixel.copy(sidecar, 8);
  // Each compressed test block is a single LZ4 literal run.
  const literal = (buf: Buffer) =>
    Buffer.concat([Buffer.from([0xf0, buf.length - 15]), buf]);
  const blocks = [primary.subarray(0, 192), primary.subarray(192), sidecar];
  const directory = Buffer.alloc(128);
  pos = directory.writeUInt32BE(blocks.length + 1, 16);
  for (const block of blocks) {
    pos = directory.writeUInt32BE(block.length, pos);
    pos = directory.writeUInt32BE(block.length + 2, pos);
    pos = directory.writeUInt16BE(3, pos);
  }
  const unused = Buffer.alloc(4096);
  pos = directory.writeUInt32BE(unused.length, pos);
  pos = directory.writeUInt32BE(unused.length, pos) + 2;
  pos = directory.writeUInt32BE(2, pos);
  pos = directory.writeBigUInt64BE(BigInt(primary.length), pos + 8);
  pos = directory.writeUInt32BE(4, pos);
  pos += directory.write('A\0', pos);
  pos = directory.writeBigUInt64BE(BigInt(primary.length), pos);
  pos =
    directory.writeBigUInt64BE(BigInt(sidecar.length + unused.length), pos) + 4;
  pos += directory.write('A.resS\0', pos);
  const info = literal(directory.subarray(0, pos));
  const header = Buffer.alloc(50);
  header.write('UnityFS\0');
  pos = header.writeUInt32BE(6, 8);
  pos += header.write('5.x.x\0' + '2018.4.36f1\0', pos);
  const body = Buffer.concat([info, ...blocks.map(literal), unused]);
  pos = header.writeBigUInt64BE(BigInt(header.length + body.length), pos);
  pos = header.writeUInt32BE(info.length, pos);
  pos = header.writeUInt32BE(info.length - 2, pos);
  header.writeUInt32BE(0x43, pos);
  return Buffer.concat([header, body]);
}

it.each([true, false])(
  'matches the Unity reader without reading unrelated blocks (streamed %s)',
  async (streamed) => {
    const bytes = fixture(streamed);
    const [asset] = load(bytes).assets('Texture2D');
    const full = asset.reader.read<Texture2DData>();
    const blob = new Blob([new Uint8Array(bytes)]);
    const slices = vi.spyOn(blob, 'slice');
    const whole = vi.spyOn(blob, 'arrayBuffer');
    const selected = [];
    for await (const tex of androidBackgrounds(blob, new Map([['hall', 1]]))) {
      selected.push(tex.name);
      expect(tex.pathId).toBe(asset.pathId);
      expect(tex.reader.read()).toEqual(full);
    }
    expect(selected).toEqual(['Hall']);
    expect(whole).not.toHaveBeenCalled();
    expect(
      slices.mock.calls.every(([, end]) => end! <= bytes.length - 4096),
    ).toBe(true);
  },
);

it('rejects a truncated archive before reading any images', async () => {
  const blob = new Blob([new Uint8Array(fixture(false).subarray(0, -1))]);
  await expect(androidBackgrounds(blob, new Map()).next()).rejects.toThrow(
    /background directory/,
  );
});
