'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {
  createDecipheriv,
  createHmac,
  pbkdf2Sync,
  timingSafeEqual,
} = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const cnSnapshot = require('./cn-snapshot.json');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const PAGE_SIZE = 4096;
const CHUNK_PAGES = 256; // 1 MiB streaming window
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

const METADATA_TABLE_FIELDS = {
  ScenarioModeExcel: new Set([
    'ModeId',
    'ModeType',
    'SubType',
    'VolumeId',
    'ChapterId',
    'EpisodeId',
    'ExposedTime',
    'Hide',
    'Open',
    'FrontScenarioGroupId',
    'BackScenarioGroupId',
  ]),
  EventContentSeasonExcel: new Set([
    'EventContentId',
    'Name',
    'EventContentOpenTime',
  ]),
  EventContentScenarioExcel: new Set([
    'Id',
    'EventContentId',
    'Order',
    'ScenarioGroupId',
  ]),
  LocalizeExcel: new Set(['Key', 'Jp']),
};

// Matches scripts/ba-script-name.mjs (xxHash32 over UTF-8 bytes, seed 0).
function scriptNameHash(text) {
  const bytes = utf8Encoder.encode(text);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p1 = 0x9e3779b1;
  const p2 = 0x85ebca77;
  const p3 = 0xc2b2ae3d;
  const p4 = 0x27d4eb2f;
  const p5 = 0x165667b1;
  const rotate = (value, bits) => (value << bits) | (value >>> (32 - bits));
  const round = (value, input) =>
    Math.imul(rotate(value + Math.imul(input, p2), 13), p1);
  let offset = 0;
  let hash;
  if (bytes.length >= 16) {
    let a = (p1 + p2) | 0;
    let b = p2;
    let c = 0;
    let d = -p1;
    while (offset <= bytes.length - 16) {
      a = round(a, view.getUint32(offset, true));
      b = round(b, view.getUint32(offset + 4, true));
      c = round(c, view.getUint32(offset + 8, true));
      d = round(d, view.getUint32(offset + 12, true));
      offset += 16;
    }
    hash = rotate(a, 1) + rotate(b, 7) + rotate(c, 12) + rotate(d, 18);
  } else {
    hash = p5;
  }
  hash = (hash + bytes.length) | 0;
  while (offset <= bytes.length - 4) {
    hash = Math.imul(
      rotate(hash + Math.imul(view.getUint32(offset, true), p3), 17),
      p4,
    );
    offset += 4;
  }
  while (offset < bytes.length) {
    hash = Math.imul(rotate(hash + Math.imul(bytes[offset++], p5), 11), p1);
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, p2);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, p3);
  return (hash ^ (hash >>> 16)) >>> 0;
}

function isPlainSqliteHeader(bytes) {
  if (!bytes || bytes.length < SQLITE_HEADER.length) return false;
  for (let i = 0; i < SQLITE_HEADER.length; i++) {
    if (bytes[i] !== SQLITE_HEADER[i]) return false;
  }
  return true;
}

function deriveMacKey(rawKey, salt) {
  const macSalt = Buffer.allocUnsafe(16);
  for (let i = 0; i < 16; i++) macSalt[i] = salt[i] ^ 0x3a;
  return pbkdf2Sync(rawKey, macSalt, 2, 32, 'sha512');
}

function canDecryptPage1(page1, keyHex) {
  if (isPlainSqliteHeader(page1)) return true;
  if (
    typeof keyHex !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(keyHex) ||
    !page1 ||
    page1.length < PAGE_SIZE
  )
    return false;
  const rawKey = Buffer.from(keyHex, 'hex');
  const macKey = deriveMacKey(rawKey, page1.subarray(0, 16));
  const pageNoBuf = Buffer.allocUnsafe(4);
  pageNoBuf.writeUInt32LE(1, 0);
  const expectedMac = createHmac('sha512', macKey)
    .update(page1.subarray(16, 4032))
    .update(pageNoBuf)
    .digest();
  return timingSafeEqual(expectedMac, page1.subarray(4032, 4096));
}

async function readFirstPage(srcPath) {
  const handle = await fs.open(srcPath, 'r');
  try {
    const stat = await handle.stat();
    const len = Math.min(PAGE_SIZE, stat.size);
    const buf = Buffer.allocUnsafe(len);
    let offset = 0;
    while (offset < len) {
      const { bytesRead } = await handle.read(
        buf,
        offset,
        len - offset,
        offset,
      );
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return { size: stat.size, firstPage: buf.subarray(0, offset) };
  } finally {
    await handle.close();
  }
}

async function decryptDatabaseFile(srcPath, destPath, keyHex, signal) {
  signal?.throwIfAborted();
  const { size, firstPage } = await readFirstPage(srcPath);
  if (isPlainSqliteHeader(firstPage)) {
    return { path: srcPath, temporary: false };
  }
  if (
    typeof keyHex !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(keyHex) ||
    size < PAGE_SIZE ||
    size % PAGE_SIZE !== 0
  ) {
    throw Error('Invalid pinned BA database or decryption key');
  }

  const rawKey = Buffer.from(keyHex, 'hex');
  const macKey = deriveMacKey(rawKey, firstPage.subarray(0, 16));
  const totalPages = size / PAGE_SIZE;
  const inBuf = Buffer.allocUnsafe(CHUNK_PAGES * PAGE_SIZE);
  const outBuf = Buffer.allocUnsafe(CHUNK_PAGES * PAGE_SIZE);
  const pageNoBuf = Buffer.allocUnsafe(4);

  const inHandle = await fs.open(srcPath, 'r');
  const outHandle = await fs.open(destPath, 'wx');
  try {
    let pageNo = 1;
    let fileOffset = 0;
    while (pageNo <= totalPages) {
      signal?.throwIfAborted();
      const pagesInChunk = Math.min(CHUNK_PAGES, totalPages - pageNo + 1);
      const chunkBytes = pagesInChunk * PAGE_SIZE;

      let readTotal = 0;
      while (readTotal < chunkBytes) {
        const { bytesRead } = await inHandle.read(
          inBuf,
          readTotal,
          chunkBytes - readTotal,
          fileOffset + readTotal,
        );
        if (bytesRead <= 0) {
          throw Error('Unexpected end of BA database while decrypting');
        }
        readTotal += bytesRead;
      }

      for (let i = 0; i < pagesInChunk; i++, pageNo++) {
        const pOffset = i * PAGE_SIZE;
        const page = inBuf.subarray(pOffset, pOffset + PAGE_SIZE);
        const outPage = outBuf.subarray(pOffset, pOffset + PAGE_SIZE);
        const offset = pageNo === 1 ? 16 : 0;

        pageNoBuf.writeUInt32LE(pageNo, 0);
        const expectedMac = createHmac('sha512', macKey)
          .update(page.subarray(offset, 4032))
          .update(pageNoBuf)
          .digest();
        if (!timingSafeEqual(expectedMac, page.subarray(4032, 4096))) {
          throw Error(`BA database authentication failed at page ${pageNo}`);
        }

        if (pageNo === 1) SQLITE_HEADER.copy(outPage, 0);
        const iv = page.subarray(4016, 4032);
        const decipher = createDecipheriv('aes-256-cbc', rawKey, iv);
        decipher.setAutoPadding(false);
        const part1 = decipher.update(page.subarray(offset, 4016));
        const part2 = decipher.final();
        part1.copy(outPage, offset);
        if (part2.length) part2.copy(outPage, offset + part1.length);
        outPage.fill(0, 4016, PAGE_SIZE);
      }

      let written = 0;
      while (written < chunkBytes) {
        const { bytesWritten } = await outHandle.write(
          outBuf,
          written,
          chunkBytes - written,
          fileOffset + written,
        );
        written += bytesWritten;
      }
      fileOffset += chunkBytes;

      // Yield between 1 MiB chunks so Electron IPC and Cancel remain responsive.
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await Promise.allSettled([inHandle.close(), outHandle.close()]);
  }

  return { path: destPath, temporary: true };
}

const SCALAR_READERS = {
  'System.Int64': [8, (v, p) => Number(v.getBigInt64(p, true))],
  'System.UInt64': [8, (v, p) => Number(v.getBigUint64(p, true))],
  'System.Int32': [4, (v, p) => v.getInt32(p, true)],
  'System.UInt32': [4, (v, p) => v.getUint32(p, true)],
  'System.Single': [4, (v, p) => v.getFloat32(p, true)],
  'System.Double': [8, (v, p) => v.getFloat64(p, true)],
  'System.Int16': [2, (v, p) => v.getInt16(p, true)],
  'System.UInt16': [2, (v, p) => v.getUint16(p, true)],
  'System.Byte': [1, (v, p) => v.getUint8(p)],
  'System.SByte': [1, (v, p) => v.getInt8(p)],
  'System.Boolean': [1, (v, p) => Boolean(v.getUint8(p))],
};

function compileDecoder(schema, typeName, allowedFields) {
  const type = schema?.types?.[typeName];
  if (!type || !Array.isArray(type.fields)) return null;
  const rawFields = allowedFields
    ? type.fields.filter((f) => allowedFields.has(f.name))
    : type.fields;

  const compiledFields = rawFields.map(({ name, field, annotation }) => {
    const enumType = schema.enums?.[annotation];
    const csType = enumType?.metadata?.underlying_type ?? field.cs_type;
    const isString = csType === 'System.String' || csType === 'string';
    const scalar = isString ? null : SCALAR_READERS[csType];
    if (!isString && !scalar) {
      throw Error(`Unsupported pinned BA scalar ${csType}`);
    }
    let enumMap = null;
    if (enumType?.members && typeof enumType.members === 'object') {
      enumMap = new Map();
      for (const [memberName, memberValue] of Object.entries(
        enumType.members,
      )) {
        if (!enumMap.has(memberValue)) enumMap.set(memberValue, memberName);
      }
    }
    const defaultValue = field.is_vector
      ? null
      : enumMap
        ? (enumMap.get(0) ?? 0)
        : isString
          ? null
          : csType === 'System.Boolean'
            ? false
            : 0;
    return {
      name,
      vtEntry: 4 + field.index * 2,
      isVector: Boolean(field.is_vector),
      isString,
      stride: isString ? 4 : scalar[0],
      readScalar: isString ? null : scalar[1],
      enumMap,
      defaultValue,
    };
  });

  return function decodeCompiledRow(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const root = v.getUint32(0, true);
    const vt = root - v.getInt32(root, true);
    const vtSize = v.getUint16(vt, true);
    const result = {};
    for (let i = 0; i < compiledFields.length; i++) {
      const f = compiledFields[i];
      const relative =
        f.vtEntry < vtSize ? v.getUint16(vt + f.vtEntry, true) : 0;
      if (!relative) {
        result[f.name] = f.isVector ? [] : f.defaultValue;
        continue;
      }
      const pos = root + relative;
      if (f.isVector) {
        const start = pos + v.getUint32(pos, true);
        const count = v.getUint32(start, true);
        const arr = new Array(count);
        for (let k = 0; k < count; k++) {
          const elemPos = start + 4 + k * f.stride;
          if (f.isString) {
            const sStart = elemPos + v.getUint32(elemPos, true);
            const sLen = v.getUint32(sStart, true);
            arr[k] = utf8Fatal.decode(
              bytes.subarray(sStart + 4, sStart + 4 + sLen),
            );
          } else {
            const val = f.readScalar(v, elemPos);
            arr[k] = f.enumMap ? (f.enumMap.get(val) ?? val) : val;
          }
        }
        result[f.name] = arr;
      } else if (f.isString) {
        const sStart = pos + v.getUint32(pos, true);
        const sLen = v.getUint32(sStart, true);
        result[f.name] = utf8Fatal.decode(
          bytes.subarray(sStart + 4, sStart + 4 + sLen),
        );
      } else {
        const val = f.readScalar(v, pos);
        result[f.name] = f.enumMap ? (f.enumMap.get(val) ?? val) : val;
      }
    }
    return result;
  };
}

function readOptionalInt64VectorAt(blob, fieldIndex) {
  if (blob.byteLength < 8) return undefined;
  const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const root = v.getUint32(0, true);
  if (root < 4 || root + 4 > blob.byteLength) return undefined;
  const vt = root - v.getInt32(root, true);
  if (vt < 0 || vt + 4 > blob.byteLength) return undefined;
  const vtSize = v.getUint16(vt, true);
  const entry = 4 + fieldIndex * 2;
  if (entry + 2 > vtSize) return null;
  const rel = v.getUint16(vt + entry, true);
  if (!rel) return null;
  const pos = root + rel;
  if (pos + 4 > blob.byteLength) return undefined;
  const start = pos + v.getUint32(pos, true);
  if (start < 0 || start + 4 > blob.byteLength) return undefined;
  const count = v.getUint32(start, true);
  if (count > 32 || start + 4 + count * 8 > blob.byteLength) return undefined;
  const values = [];
  for (let i = 0; i < count; i++) {
    const id = Number(v.getBigInt64(start + 4 + i * 8, true));
    if (!Number.isSafeInteger(id) || id < 0) return undefined;
    values.push(id);
  }
  return values;
}

function safeDecodeTable(db, tableName, typeName, schema, allowedFields) {
  const decoder = compileDecoder(schema, typeName, allowedFields);
  if (!decoder) return [];
  let stmt;
  try {
    stmt = db.prepare(`SELECT Bytes FROM "${tableName}" ORDER BY rowid`);
  } catch {
    return [];
  }
  const decoded = [];
  for (const record of stmt.iterate()) {
    try {
      decoded.push(decoder(record.Bytes));
    } catch {
      // Isolate individual row decode errors so other rows remain usable.
    }
  }
  return decoded;
}

function decodeScenarioModes(db, schema, allGroupIds, allowShiftProbe) {
  const modeType = schema?.types?.ScenarioModeExcel;
  if (!modeType) return [];
  let stmt;
  try {
    stmt = db.prepare(
      'SELECT Bytes FROM "ScenarioModeDBSchema" ORDER BY rowid',
    );
  } catch {
    return [];
  }

  const baseFields = new Set(METADATA_TABLE_FIELDS.ScenarioModeExcel);
  baseFields.delete('BackScenarioGroupId');
  const baseDecoder = compileDecoder(schema, 'ScenarioModeExcel', baseFields);
  const backField = modeType.fields.find(
    (f) => f.name === 'BackScenarioGroupId',
  );
  const baseBackIndex = backField?.field?.index ?? 18;

  const parsedRows = [];
  for (const record of stmt.iterate()) {
    const blob = record.Bytes;
    if (!blob || blob.byteLength < 8) continue;
    try {
      const row = baseDecoder(blob);
      if (!row.ModeId) continue;
      parsedRows.push({ blob, row });
    } catch {
      // Skip individual malformed rows rather than dropping the whole table.
    }
  }

  let backIndex = null;
  const maxDelta = allowShiftProbe ? 4 : 0;
  for (let delta = 0; delta <= maxDelta; delta++) {
    const idx = baseBackIndex + delta;
    let valid = true;
    let sawVector = false;
    let matchedGroup = false;
    for (let i = 0; i < parsedRows.length; i++) {
      const vec = readOptionalInt64VectorAt(parsedRows[i].blob, idx);
      if (vec === undefined) {
        valid = false;
        break;
      }
      if (vec && vec.length) {
        sawVector = true;
        if (vec.some((id) => allGroupIds.has(id))) matchedGroup = true;
      }
    }
    if (valid && (matchedGroup || (!sawVector && delta === 0))) {
      backIndex = idx;
      break;
    }
  }

  return parsedRows.map(({ blob, row }) => {
    const back =
      backIndex !== null ? readOptionalInt64VectorAt(blob, backIndex) : null;
    row.BackScenarioGroupId = Array.isArray(back) ? back : [];
    return row;
  });
}

function collectNeededLocalizeKeys(modes, eventSeasons, eventScenarios) {
  const keys = new Set();
  const add = (text) => {
    if (typeof text === 'string' && text) keys.add(scriptNameHash(text));
  };
  for (const mode of modes) {
    if (mode.Hide || !mode.Open) continue;
    const modeType = String(mode.ModeType ?? '');
    const subType = String(mode.SubType ?? '');
    if (modeType === 'Main' || modeType === 'Prologue') {
      add(`Main_Chapter_Title_${mode.VolumeId}_${mode.ChapterId}`);
      add(`Main_Volume_Title_${mode.VolumeId}`);
      add(
        `Main_Episode_Title_${mode.VolumeId}_${mode.ChapterId}_${mode.EpisodeId}`,
      );
    } else if (modeType === 'Sub' && subType === 'Club') {
      add(`Sub_Volume_Title_${mode.VolumeId}`);
      add(
        `Sub_Episode_Title_${mode.VolumeId}_${mode.ChapterId}_${mode.EpisodeId}`,
      );
    }
  }
  const seasonById = new Map();
  for (const season of eventSeasons) {
    const id = Number(season.EventContentId);
    if (id && !seasonById.has(id)) seasonById.set(id, season);
  }
  for (const sc of eventScenarios) {
    const eventId = Number(sc.EventContentId);
    const season = seasonById.get(eventId);
    add(season?.Name || `Event_Name_${eventId}`);
    add(`EventContent_Name_${eventId}`);
  }
  return keys;
}

function decodeFilteredLocalize(
  db,
  schema,
  neededKeys,
  captionEnglish,
  field = 'Jp',
) {
  // The 52000_01 Timeline reads these strings outside ScenarioScript.
  const captions = new Set();
  for (let i = 1; i <= 9; i++) {
    const key = scriptNameHash('ScCutScene_52000_01_01_Original_00' + i);
    captions.add(key);
    neededKeys.add(key);
  }
  const enDecoder = compileDecoder(schema, 'LocalizeExcel', new Set(['En']));
  const keyDecoder = compileDecoder(schema, 'LocalizeExcel', new Set(['Key']));
  const textDecoder = compileDecoder(schema, 'LocalizeExcel', new Set([field]));
  if (!keyDecoder || !textDecoder) return [];
  let stmt;
  try {
    stmt = db.prepare('SELECT Bytes FROM "LocalizeDBSchema" ORDER BY rowid');
  } catch {
    return [];
  }
  const entries = [];
  for (const record of stmt.iterate()) {
    try {
      const { Key } = keyDecoder(record.Bytes);
      if (typeof Key !== 'number' || !neededKeys.has(Key)) continue;
      const text = textDecoder(record.Bytes)[field];
      if (typeof text === 'string') entries.push([Key, text]);
      if (captions.has(Key) && enDecoder) {
        const { En } = enDecoder(record.Bytes);
        if (En) captionEnglish[Key] = En;
      }
    } catch {
      // Isolate individual malformed rows.
    }
  }
  return entries;
}

async function resolveKeyForFile(srcPath, options) {
  const { firstPage } = await readFirstPage(srcPath);
  const candidates = options.keyCandidates;
  if (isPlainSqliteHeader(firstPage)) return candidates[0] ?? '';

  for (const candidate of candidates) {
    options.signal?.throwIfAborted();
    if (canDecryptPage1(firstPage, candidate)) return candidate;
  }

  if (options.fetchRemoteKey) {
    try {
      options.signal?.throwIfAborted();
      const remoteKey = await options.fetchRemoteKey();
      options.signal?.throwIfAborted();
      if (
        typeof remoteKey === 'string' &&
        /^[a-f0-9]{64}$/i.test(remoteKey) &&
        canDecryptPage1(firstPage, remoteKey)
      ) {
        return remoteKey.toLowerCase();
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }

  return candidates[0] ?? '';
}

async function extractBaCatalogFromFile(srcPath, options) {
  const {
    schema,
    allowShiftProbe = false,
    existingGroups = [],
    tempRoot,
    signal,
  } = options;
  signal?.throwIfAborted();

  const keyHex = await resolveKeyForFile(srcPath, options);
  signal?.throwIfAborted();

  let workDir = null;
  let db = null;
  try {
    await fs.mkdir(tempRoot, { recursive: true });
    workDir = await fs.mkdtemp(path.join(tempRoot, 'extract-'));
    const plainDest = path.join(workDir, 'ExcelDB.plain.db');
    const decrypted = await decryptDatabaseFile(
      srcPath,
      plainDest,
      keyHex,
      signal,
    );
    signal?.throwIfAborted();

    db = new DatabaseSync(decrypted.path, { readOnly: true });

    const existingSet = new Set(existingGroups);
    const eventPairs = [];
    try {
      for (const { Bytes } of db
        .prepare('SELECT Bytes FROM EventContentStageDBSchema')
        .iterate()) {
        const front = readOptionalInt64VectorAt(Bytes, 21);
        const back = readOptionalInt64VectorAt(Bytes, 22);
        if (front?.length === 1 && back?.length === 1)
          eventPairs.push([front[0], back[0]]);
      }
    } catch {
      // Some databases omit stages. Retain the scenario links alone.
    }

    const discoveredIds = [];
    const groupRows = new Map();
    const scriptDecoder = compileDecoder(schema, 'ScenarioScriptExcel');
    if (!scriptDecoder) {
      throw Error('Unknown pinned BA table ScenarioScriptExcel');
    }

    let scriptRows;
    let rowsScanned = 0;
    if (existingSet.size) {
      // The GroupId index covers this scan. Count skipped rows so even a
      // fully cached sync yields to cancellation at regular intervals.
      const groups = db.prepare(
        'SELECT GroupId, count(*) AS rowCount FROM ScenarioScriptDBSchema GROUP BY GroupId ORDER BY GroupId',
      );
      const missing = [];
      let integerIds = true;
      for (const { GroupId, rowCount } of groups.iterate()) {
        // SQL equality can disagree with Number() for NULL or text IDs.
        if (!Number.isSafeInteger(GroupId)) integerIds = false;
        const id = Number(GroupId);
        discoveredIds.push(id);
        if (!existingSet.has(id)) missing.push(id);
        rowsScanned += rowCount;
        if (rowsScanned >= 8192) {
          await new Promise((resolve) => setImmediate(resolve));
          signal?.throwIfAborted();
          rowsScanned = 0;
        }
      }

      if (!missing.length) {
        scriptRows = [];
      } else if (integerIds && missing.length < discoveredIds.length) {
        // This connection-local table leaves the read-only snapshot untouched.
        // One query works without JSON1, a large parameter list or a group index.
        db.exec('CREATE TEMP TABLE missing_groups (id INTEGER PRIMARY KEY)');
        const insert = db.prepare('INSERT INTO temp.missing_groups VALUES (?)');
        for (const id of missing) insert.run(id);
        scriptRows = db
          .prepare(
            `SELECT GroupId, Bytes FROM ScenarioScriptDBSchema
             WHERE GroupId IN (SELECT id FROM temp.missing_groups)
             ORDER BY GroupId, rowid`,
          )
          .iterate();
      }
    }

    // Keep the original scan for cold imports, stale caches and non-integer IDs.
    scriptRows ??= db
      .prepare(
        'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY GroupId, rowid',
      )
      .iterate();
    for (const record of scriptRows) {
      if (++rowsScanned % 8192 === 0) {
        await new Promise((resolve) => setImmediate(resolve));
        signal?.throwIfAborted();
      }
      const groupId = Number(record.GroupId);
      if (existingSet.has(groupId)) continue;
      const row = scriptDecoder(record.Bytes);
      if (row.TeenMode) continue;
      let list = groupRows.get(groupId);
      if (!list) {
        list = [];
        groupRows.set(groupId, list);
      }
      list.push(row);
    }

    signal?.throwIfAborted();

    // Preserve database order, excluding new groups with only TeenMode rows.
    const allGroupIds = new Set(
      existingSet.size
        ? discoveredIds.filter((id) => existingSet.has(id) || groupRows.has(id))
        : groupRows.keys(),
    );

    const modes = decodeScenarioModes(db, schema, allGroupIds, allowShiftProbe);
    const eventSeasons = safeDecodeTable(
      db,
      'EventContentSeasonDBSchema',
      'EventContentSeasonExcel',
      schema,
      METADATA_TABLE_FIELDS.EventContentSeasonExcel,
    );
    const eventScenarios = safeDecodeTable(
      db,
      'EventContentScenarioDBSchema',
      'EventContentScenarioExcel',
      schema,
      METADATA_TABLE_FIELDS.EventContentScenarioExcel,
    );
    const neededLocalizeKeys = collectNeededLocalizeKeys(
      modes,
      eventSeasons,
      eventScenarios,
    );
    const captionEnglish = {};
    const localizeEntries = decodeFilteredLocalize(
      db,
      schema,
      neededLocalizeKeys,
      captionEnglish,
      options.region === 'cn' ? 'Kr' : 'Jp',
    );

    const hasNewGroups = groupRows.size > 0;
    const characters = hasNewGroups
      ? safeDecodeTable(
          db,
          'ScenarioCharacterNameDBSchema',
          'ScenarioCharacterNameExcel',
          schema,
        )
      : [];
    const includeMedia = hasNewGroups || options.refreshMediaTables;
    const videos = includeMedia
      ? safeDecodeTable(db, 'VideoDBSchema', 'VideoExcel', schema)
      : [];
    const backgrounds = includeMedia
      ? safeDecodeTable(
          db,
          'ScenarioBGNameDBSchema',
          'ScenarioBGNameExcel',
          schema,
        )
      : [];
    const bgm = includeMedia
      ? safeDecodeTable(db, 'BGMDBSchema', 'BGMExcel', schema)
      : [];
    const transitions = includeMedia
      ? safeDecodeTable(
          db,
          'ScenarioTransitionDBSchema',
          'ScenarioTransitionExcel',
          schema,
        )
      : [];

    return {
      groupRows: Array.from(groupRows.entries()),
      allGroupIds: Array.from(allGroupIds),
      characters,
      localizeEntries,
      captionEnglish,
      modes,
      eventSeasons,
      eventScenarios,
      videos,
      eventPairs,
      backgrounds,
      bgm,
      transitions,
      totalGroupsInDb: allGroupIds.size,
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {}
    }
    if (workDir) {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function validateExtractionRequest(request) {
  if (!request || typeof request !== 'object') {
    throw Error('Invalid Blue Archive catalog extraction request.');
  }
  const { region, keyCandidates, schema, existingGroups } = request;
  // The pinned mainland release is plain SQLite. Only permit this
  // text-only extraction for the verified file, with no remote key lookup.
  if (region === 'cn') {
    if (request.spec?.url !== cnSnapshot.url || request.allowRemoteKey)
      throw Error('Invalid Blue Archive mainland snapshot request.');
  } else if (region !== 'jp' && region !== 'gl') {
    throw Error('Invalid Blue Archive region.');
  }
  if (
    !Array.isArray(keyCandidates) ||
    (keyCandidates.length === 0 && region !== 'cn') ||
    keyCandidates.length > 8 ||
    !keyCandidates.every(
      (key) => typeof key === 'string' && /^[a-f0-9]{64}$/i.test(key),
    )
  ) {
    throw Error('Invalid Blue Archive database key candidates.');
  }
  if (
    !schema ||
    typeof schema !== 'object' ||
    !schema.types ||
    typeof schema.types !== 'object' ||
    !schema.enums ||
    typeof schema.enums !== 'object'
  ) {
    throw Error('Invalid Blue Archive database schema.');
  }
  if (existingGroups !== undefined) {
    if (
      !Array.isArray(existingGroups) ||
      existingGroups.length > 50_000 ||
      !existingGroups.every((id) => Number.isSafeInteger(id) && id >= 0)
    ) {
      throw Error('Invalid Blue Archive existing group list.');
    }
  }
}

async function extractBaCatalog(downloader, request, tempRoot) {
  validateExtractionRequest(request);
  const signal = downloader.controller.signal;
  signal.throwIfAborted();
  const ensured = await downloader.ensureCatalogAsset(request.spec);
  signal.throwIfAborted();

  const fetchRemoteKey = request.allowRemoteKey
    ? async () => {
        const res = await downloader.fetchAllowlisted(
          `https://ba.zmkimu.com/${request.region}`,
          { maxBytes: 256 },
        );
        const key = new TextDecoder().decode(res.bytes).trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(key)) {
          throw Error('Invalid Blue Archive database key response.');
        }
        return key;
      }
    : undefined;

  return extractBaCatalogFromFile(ensured.file, {
    region: request.region,
    keyCandidates: request.keyCandidates,
    schema: request.schema,
    allowShiftProbe: Boolean(request.allowShiftProbe),
    existingGroups: request.existingGroups ?? [],
    refreshMediaTables: Boolean(request.refreshMediaTables),
    fetchRemoteKey,
    tempRoot:
      tempRoot ?? path.join(path.dirname(downloader.directory), 'ba-db-tmp'),
    signal,
  });
}

module.exports = {
  canDecryptPage1,
  decryptDatabaseFile,
  extractBaCatalogFromFile,
  extractBaCatalog,
  scriptNameHash,
};
