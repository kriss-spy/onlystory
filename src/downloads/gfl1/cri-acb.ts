// Pure-JS CRI @UTF + AFS2 extractor for GFL1 .acb audio banks.

const utf8Decoder = new TextDecoder('utf-8');

type UtfValue = number | bigint | string | Uint8Array | null;
type UtfRow = Record<string, UtfValue>;

function readCString(bytes: Uint8Array, offset: number): string {
  if (offset < 0 || offset >= bytes.length) return '';
  let end = offset;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return utf8Decoder.decode(bytes.subarray(offset, end));
}

function readTypedValue(
  view: DataView,
  bytes: Uint8Array,
  pos: number,
  type: number,
  stringsBase: number,
  dataBase: number,
): { value: UtfValue; nextPos: number } {
  switch (type) {
    case 0:
      return { value: view.getUint8(pos), nextPos: pos + 1 };
    case 1:
      return { value: view.getInt8(pos), nextPos: pos + 1 };
    case 2:
      return { value: view.getUint16(pos, false), nextPos: pos + 2 };
    case 3:
      return { value: view.getInt16(pos, false), nextPos: pos + 2 };
    case 4:
      return { value: view.getUint32(pos, false), nextPos: pos + 4 };
    case 5:
      return { value: view.getInt32(pos, false), nextPos: pos + 4 };
    case 6:
      return { value: view.getBigUint64(pos, false), nextPos: pos + 8 };
    case 7:
      return { value: view.getBigInt64(pos, false), nextPos: pos + 8 };
    case 8:
      return { value: view.getFloat32(pos, false), nextPos: pos + 4 };
    case 9:
      return { value: view.getFloat64(pos, false), nextPos: pos + 8 };
    case 10: {
      const strOffset = view.getUint32(pos, false);
      return {
        value: readCString(bytes, stringsBase + strOffset),
        nextPos: pos + 4,
      };
    }
    case 11: {
      const blobOffset = view.getUint32(pos, false);
      const blobSize = view.getUint32(pos + 4, false);
      const start = dataBase + blobOffset;
      const end = Math.min(bytes.length, start + blobSize);
      return {
        value:
          blobSize > 0 && start <= end
            ? bytes.subarray(start, end)
            : new Uint8Array(0),
        nextPos: pos + 8,
      };
    }
    default:
      throw new Error(`Unsupported CRI @UTF column type: ${type}`);
  }
}

export function parseCriUtfTable(bytes: Uint8Array): UtfRow[] {
  if (
    bytes.length < 32 ||
    bytes[0] !== 0x40 || // '@'
    bytes[1] !== 0x55 || // 'U'
    bytes[2] !== 0x54 || // 'T'
    bytes[3] !== 0x46 // 'F'
  ) {
    throw new Error('Invalid CRI @UTF header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rowsOffset = view.getUint16(10, false) + 8;
  const stringsOffset = view.getUint32(12, false) + 8;
  const dataOffset = view.getUint32(16, false) + 8;
  const columnCount = view.getUint16(24, false);
  const rowLength = view.getUint16(26, false);
  const rowCount = view.getUint32(28, false);

  interface ColumnDef {
    name: string;
    type: number;
    storage: number;
    constant: UtfValue;
  }

  const columns: ColumnDef[] = [];
  let pos = 32;
  for (let i = 0; i < columnCount; i++) {
    const flags = view.getUint8(pos++);
    const type = flags & 0x0f;
    const storage = flags & 0xf0;
    let name = `col_${i}`;
    if (storage & 0x10) {
      const nameOffset = view.getUint32(pos, false);
      pos += 4;
      name = readCString(bytes, stringsOffset + nameOffset);
    }
    let constant: UtfValue = null;
    if ((storage & 0x20) !== 0 && (storage & 0x40) === 0) {
      const read = readTypedValue(
        view,
        bytes,
        pos,
        type,
        stringsOffset,
        dataOffset,
      );
      constant = read.value;
      pos = read.nextPos;
    }
    columns.push({ name, type, storage, constant });
  }

  const rows: UtfRow[] = [];
  for (let r = 0; r < rowCount; r++) {
    let rowPos = rowsOffset + r * rowLength;
    const row: UtfRow = {};
    for (const col of columns) {
      if ((col.storage & 0x40) !== 0) {
        const read = readTypedValue(
          view,
          bytes,
          rowPos,
          col.type,
          stringsOffset,
          dataOffset,
        );
        row[col.name] = read.value;
        rowPos = read.nextPos;
      } else if ((col.storage & 0x20) !== 0) {
        row[col.name] = col.constant;
      } else {
        row[col.name] = null;
      }
    }
    rows.push(row);
  }
  return rows;
}

export interface Afs2Entry {
  id: number;
  bytes: Uint8Array;
  format: 'hca' | 'adx' | 'unknown';
}

function detectAudioFormat(bytes: Uint8Array): 'hca' | 'adx' | 'unknown' {
  if (
    bytes.length >= 16 &&
    (bytes[0] & 0x7f) === 0x48 &&
    (bytes[1] & 0x7f) === 0x43 &&
    (bytes[2] & 0x7f) === 0x41 &&
    bytes[3] === 0x00
  ) {
    return 'hca';
  }
  if (bytes.length >= 16 && bytes[0] === 0x80 && bytes[1] === 0x00) {
    return 'adx';
  }
  return 'unknown';
}

export function parseAfs2(bytes: Uint8Array): Map<number, Afs2Entry> {
  if (
    bytes.length < 16 ||
    bytes[0] !== 0x41 || // 'A'
    bytes[1] !== 0x46 || // 'F'
    bytes[2] !== 0x53 || // 'S'
    bytes[3] !== 0x32 // '2'
  ) {
    throw new Error('Invalid AFS2 header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offsetSize = view.getUint8(5);
  const idSize = view.getUint8(6);
  const count = view.getUint32(8, true);
  const alignment = Math.max(1, view.getUint16(12, true));

  const idsOffset = 16;
  const offsetsOffset = idsOffset + count * idSize;

  const readInt = (pos: number, size: number) =>
    size === 2 ? view.getUint16(pos, true) : view.getUint32(pos, true);

  const entries = new Map<number, Afs2Entry>();
  for (let i = 0; i < count; i++) {
    const id = readInt(idsOffset + i * idSize, idSize);
    const rawStart = readInt(offsetsOffset + i * offsetSize, offsetSize);
    const alignedStart =
      rawStart % alignment === 0
        ? rawStart
        : rawStart + (alignment - (rawStart % alignment));
    const end = readInt(offsetsOffset + (i + 1) * offsetSize, offsetSize);
    if (alignedStart <= end && end <= bytes.length) {
      const slice = bytes.subarray(alignedStart, end);
      entries.set(id, {
        id,
        bytes: slice,
        format: detectAudioFormat(slice),
      });
    }
  }
  return entries;
}

export interface AcbCueStream {
  name: string;
  awbId: number;
  bytes: Uint8Array;
  format: 'hca' | 'adx' | 'unknown';
}

function asBlob(value: UtfValue | undefined): Uint8Array | null {
  return value instanceof Uint8Array && value.length > 0 ? value : null;
}

function asNumber(value: UtfValue | undefined): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  return -1;
}

function parseSubtable(blob: Uint8Array | null): UtfRow[] {
  if (!blob || blob.length < 32) return [];
  try {
    return parseCriUtfTable(blob);
  } catch {
    return [];
  }
}

function resolveWaveformIds(
  refType: number,
  refIndex: number,
  synthRows: UtfRow[],
  sequenceRows: UtfRow[],
  trackRows: UtfRow[],
  trackEventRows: UtfRow[],
  depth = 0,
): number[] {
  if (depth > 8 || refIndex < 0) return [];
  if (refType === 1) {
    // Direct WaveformTable index
    return [refIndex];
  }
  if (refType === 2) {
    // SynthTable
    const synth = synthRows[refIndex];
    if (!synth) return [];
    const items = asBlob(synth.ReferenceItems);
    if (!items || items.length < 4) return [];
    const view = new DataView(items.buffer, items.byteOffset, items.byteLength);
    const out: number[] = [];
    for (let i = 0; i + 4 <= items.length; i += 4) {
      const childType = view.getUint16(i, false);
      const childIndex = view.getUint16(i + 2, false);
      out.push(
        ...resolveWaveformIds(
          childType,
          childIndex,
          synthRows,
          sequenceRows,
          trackRows,
          trackEventRows,
          depth + 1,
        ),
      );
    }
    return out;
  }
  if (refType === 3) {
    // SequenceTable -> TrackIndex -> TrackTable -> EventIndex -> TrackEventTable
    const seq = sequenceRows[refIndex];
    if (!seq) return [];
    const tracks = asBlob(seq.TrackIndex);
    if (!tracks || tracks.length < 2) return [];
    const view = new DataView(
      tracks.buffer,
      tracks.byteOffset,
      tracks.byteLength,
    );
    const out: number[] = [];
    for (let i = 0; i + 2 <= tracks.length; i += 2) {
      const trackIdx = view.getUint16(i, false);
      const track = trackRows[trackIdx];
      if (!track) continue;
      const eventIdx = asNumber(track.EventIndex);
      const event = trackEventRows[eventIdx];
      if (!event) continue;
      const command = asBlob(event.Command);
      if (!command) continue;
      // Walk CRI sequence command TLVs looking for note-on (code 2000, size 4: u16 type + u16 index)
      const cView = new DataView(
        command.buffer,
        command.byteOffset,
        command.byteLength,
      );
      let pos = 0;
      while (pos + 3 <= command.length) {
        const code = cView.getUint16(pos, false);
        const size = cView.getUint8(pos + 2);
        pos += 3;
        if (pos + size > command.length) break;
        if (code === 2000 && size >= 4) {
          const childType = cView.getUint16(pos, false);
          const childIndex = cView.getUint16(pos + 2, false);
          out.push(
            ...resolveWaveformIds(
              childType,
              childIndex,
              synthRows,
              sequenceRows,
              trackRows,
              trackEventRows,
              depth + 1,
            ),
          );
        }
        pos += size;
      }
    }
    return out;
  }
  return [];
}

/**
 * Extract named audio streams from an embedded-AWB CRI .acb file.
 */
export function extractAcbStreams(
  acbBytes: Uint8Array,
): Map<string, AcbCueStream> {
  const rootRows = parseCriUtfTable(acbBytes);
  const root = rootRows[0];
  if (!root) return new Map();

  const awbBlob = asBlob(root.AwbFile);
  if (!awbBlob) return new Map();
  const afs2 = parseAfs2(awbBlob);

  const cueNameRows = parseSubtable(asBlob(root.CueNameTable));
  const cueRows = parseSubtable(asBlob(root.CueTable));
  const synthRows = parseSubtable(asBlob(root.SynthTable));
  const sequenceRows = parseSubtable(asBlob(root.SequenceTable));
  const trackRows = parseSubtable(asBlob(root.TrackTable));
  const trackEventRows = parseSubtable(asBlob(root.TrackEventTable));
  const waveformRows = parseSubtable(asBlob(root.WaveformTable));

  const streams = new Map<string, AcbCueStream>();
  for (const nameRow of cueNameRows) {
    const name = typeof nameRow.CueName === 'string' ? nameRow.CueName : '';
    const cueIndex = asNumber(nameRow.CueIndex);
    if (!name || cueIndex < 0 || cueIndex >= cueRows.length) continue;
    const cue = cueRows[cueIndex];
    const refType = asNumber(cue.ReferenceType);
    const refIndex = asNumber(cue.ReferenceIndex);
    const wfIndices = resolveWaveformIds(
      refType,
      refIndex,
      synthRows,
      sequenceRows,
      trackRows,
      trackEventRows,
    );
    for (const wfIdx of wfIndices) {
      const wf = waveformRows[wfIdx];
      if (!wf) continue;
      const awbId =
        wf.MemoryAwbId !== undefined && wf.MemoryAwbId !== null
          ? asNumber(wf.MemoryAwbId)
          : asNumber(wf.Id);
      const entry = afs2.get(awbId);
      if (entry && entry.bytes.length > 0) {
        streams.set(name, {
          name,
          awbId,
          bytes: entry.bytes,
          format: entry.format,
        });
        break;
      }
    }
  }
  return streams;
}

export function findAcbStream(
  streams: Map<string, AcbCueStream>,
  cueName: string,
): AcbCueStream | undefined {
  const exact = streams.get(cueName);
  if (exact) return exact;
  const lower = cueName.toLowerCase();
  for (const [key, value] of streams) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}
