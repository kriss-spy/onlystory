import { execFileSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import { zipSync } from 'fflate';

// Single-row CRI @UTF tables with one constant per column. Generate a small
// bank locally so the browser test exercises the real parser and audio worker.
function table(row: Record<string, string | number | Buffer>) {
  const columns: Buffer[] = [];
  const blobs: Buffer[] = [];
  let strings = '';
  let size = 0;
  function stringOffset(value: string) {
    const start = strings.length;
    strings += value + '\0';
    return start;
  }
  for (const [name, value] of Object.entries(row)) {
    const column = Buffer.alloc(Buffer.isBuffer(value) ? 13 : 9);
    column.writeUInt32BE(stringOffset(name), 1);
    if (Buffer.isBuffer(value)) {
      column[0] = 0x3b;
      column.writeUInt32BE(size, 5);
      column.writeUInt32BE(value.length, 9);
      blobs.push(value);
      size += value.length;
    } else {
      column[0] = typeof value === 'string' ? 0x3a : 0x34;
      column.writeUInt32BE(
        typeof value === 'string' ? stringOffset(value) : value,
        5,
      );
    }
    columns.push(column);
  }
  const header = Buffer.alloc(32);
  const defs = Buffer.concat(columns);
  const rows = header.length + defs.length - 8;
  header.write('@UTF');
  header.writeUInt32BE(rows + strings.length + size, 4);
  header.writeUInt16BE(rows, 10);
  header.writeUInt32BE(rows, 12);
  header.writeUInt32BE(rows + strings.length, 16);
  header.writeUInt16BE(columns.length, 24);
  header.writeUInt32BE(1, 28);
  return Buffer.concat([header, defs, Buffer.from(strings), ...blobs]);
}

export function testAudioBank() {
  const tone = execFileSync(ffmpeg!, [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=0.3',
    '-c:a',
    'adpcm_adx',
    '-f',
    'adx',
    'pipe:1',
  ]);
  // One AFS2 file with a 16-bit ID and 32-bit start and end offsets.
  const header = Buffer.alloc(26);
  header.write('AFS2');
  header[5] = 4;
  header[6] = 2;
  header.writeUInt32LE(1, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt32LE(header.length, 18);
  header.writeUInt32LE(header.length + tone.length, 22);
  const bank = table({
    AwbFile: Buffer.concat([header, tone]),
    CueNameTable: table({ CueName: 'Theme', CueIndex: 0 }),
    CueTable: table({ ReferenceType: 1, ReferenceIndex: 0 }),
    WaveformTable: table({ Id: 0 }),
  });
  return Buffer.from(zipSync({ 'Theme.acb': bank }));
}
