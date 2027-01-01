import {
  BinaryReader,
  ClassID,
  decompressLz4,
  load,
  NodeFlags,
  ObjectReader,
  readAssetBundle,
  readSerializedFile,
  readTexture2D,
  type ObjectInfo,
  type Texture2DData,
} from 'unity-asset-reader';

export interface ImageAsset {
  pathId: bigint;
  name: string;
  reader: { read(): Texture2DData };
}

const MiB = 1024 * 1024;

// GFL1's large US and CN background archives are UnityFS 6, with a
// front-loaded LZ4 directory and independently compressed 128 KiB blocks.
// Keep the generic Unity loader for other archive layouts.
async function directory(blob: Blob) {
  const slice = async (start: number, size: number) =>
    new Uint8Array(await blob.slice(start, start + size).arrayBuffer());
  const file = new BinaryReader(await slice(0, 128));
  if (file.readStringToNull(8) !== 'UnityFS' || file.readUInt32() !== 6) return;
  file.readStringToNull(32);
  if (!file.readStringToNull(32).startsWith('2018.')) return;
  const length = file.readUInt64();
  const compressed = file.readUInt32();
  const size = file.readUInt32();
  const flags = file.readUInt32();
  if (flags !== 0x43 && flags !== 0x42) return;
  if (length !== BigInt(blob.size) || size > MiB || compressed > MiB)
    throw Error('Invalid GFL1 background directory.');
  const info = new BinaryReader(
    decompressLz4(await slice(file.position, compressed), size),
  );
  info.position = 16; // Uncompressed data hash
  const blocks: {
    start: number;
    length: number;
    codec: number;
    offset: number;
    packed: number;
  }[] = [];
  let offset = file.position + compressed;
  let total = 0;
  const count = info.readUInt32();
  for (let i = 0; i < count; i++) {
    const length = info.readUInt32();
    const packed = info.readUInt32();
    const codec = info.readUInt16() & 63;
    if (codec !== 0 && codec !== 2 && codec !== 3) return;
    if (
      !length ||
      !packed ||
      length > MiB ||
      packed > MiB ||
      (!codec && length !== packed)
    )
      throw Error('Invalid GFL1 background block.');
    blocks.push({ start: total, length, codec, offset, packed });
    offset += packed;
    total += length;
  }

  if (offset !== blob.size) throw Error('Incomplete GFL1 background blocks.');

  // Only inflate blocks that intersect metadata or a selected texture.
  const files = new Map<
    string,
    (offset: number, length: number) => Promise<Uint8Array>
  >();
  let serialized: string | undefined;
  const nodes = info.readUInt32();
  for (let i = 0; i < nodes; i++) {
    const base = Number(info.readUInt64());
    const limit = Number(info.readUInt64());
    const flags = info.readUInt32();
    const name = info.readStringToNull();
    if (base + limit > total || files.has(name))
      throw Error('Invalid GFL1 background file.');
    if (flags & NodeFlags.SerializedFile) {
      if (serialized) return;
      serialized = name;
    }
    files.set(name, async (offset, length) => {
      if (
        offset < 0 ||
        length < 0 ||
        offset + length > limit ||
        length > 32 * MiB
      )
        throw Error('Invalid GFL1 background data range.');
      const result = new Uint8Array(length);
      const start = base + offset;
      for (const block of blocks) {
        if (block.start >= start + length) break;
        if (block.start + block.length <= start) continue;
        const packed = await slice(block.offset, block.packed);
        const data = block.codec ? decompressLz4(packed, block.length) : packed;
        const from = Math.max(0, start - block.start);
        result.set(
          data.subarray(from, start + length - block.start),
          block.start + from - start,
        );
      }
      return result;
    });
  }
  if (serialized) return { read: files.get(serialized)!, files };
}

// Use the library's object readers on individual ranges instead of expanding
// the entire archive and its .resS sidecar into a 300+ MB WebView buffer.
export async function* androidBackgrounds(
  blob: Blob,
  wanted: ReadonlyMap<string, unknown>,
): AsyncGenerator<ImageAsset> {
  const archive = await directory(blob);
  if (!archive) {
    yield* load(new Uint8Array(await blob.arrayBuffer())).assets('Texture2D');
    return;
  }
  const { read, files } = archive;
  // Unity 2018 uses a 20-byte SerializedFile header before the object table.
  const metadataSize = new BinaryReader(await read(0, 4)).readUInt32();
  const file = readSerializedFile(await read(0, 20 + metadataSize));
  const object = async (entry: ObjectInfo) =>
    new ObjectReader(await read(entry.byteStart, entry.byteSize), file, {
      ...entry,
      byteStart: 0,
    });
  const bundle = file.objects.find(
    (entry) => entry.classId === ClassID.AssetBundle,
  );
  if (!bundle) throw Error('Missing GFL1 background catalog.');
  const ids = new Set<bigint>();
  for (const [path, { asset }] of readAssetBundle(await object(bundle))
    .m_Container) {
    const name = path
      .slice(path.lastIndexOf('/') + 1)
      .replace(/\.[^.]+$/, '')
      .toLowerCase();
    if (asset.m_FileID === 0 && wanted.has(name)) ids.add(asset.m_PathID);
  }
  for (const entry of file.objects) {
    if (entry.classId !== ClassID.Texture2D || !ids.has(entry.pathId)) continue;
    const reader = await object(entry);
    const texture = readTexture2D(reader);
    const stream = texture.m_StreamData;
    let imageData = texture['image data'];
    if (!imageData.length && stream?.path) {
      const resource = files.get(
        stream.path.slice(stream.path.lastIndexOf('/') + 1),
      );
      if (!resource) throw Error('Missing GFL1 background resource.');
      imageData = await resource(stream.offset, stream.size);
    }
    yield {
      pathId: entry.pathId,
      name: texture.m_Name,
      reader: {
        read: () => ({ ...texture, imageData, platform: reader.platform }),
      },
    };
  }
}
