// The pinned JP schema is already used by the maintainer's Python exporter.
// Importing it here decodes original database rows on the user's machine.
import schema from '../../../scripts/ba-jp-schema-1.73.json' with { type: 'json' };
import initSqlJs from 'sql.js';
import {
  cachedDatabaseChapter,
  cacheDatabasePart,
  baDatabaseSchema,
} from './source-cache.mjs';

const header = new TextEncoder().encode('SQLite format 3\0');
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const emptyBytes = new Uint8Array(0);
let sqlJsPromise;

function getNodeCrypto() {
  return typeof process !== 'undefined' &&
    typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:crypto')
    : null;
}

export function loadSqlJs() {
  if (!sqlJsPromise) {
    const hasLocation = typeof self !== 'undefined' && !!self.location?.href;
    sqlJsPromise = initSqlJs(
      hasLocation
        ? {
            locateFile: () =>
              new URL('/vendor/sqlite/sql-wasm.wasm', self.location.href).href,
          }
        : undefined,
    ).catch((error) => {
      sqlJsPromise = undefined;
      throw error;
    });
  }
  return sqlJsPromise;
}

export async function canDecryptDatabase(bytes, keyHex) {
  if (header.every((b, i) => bytes[i] === b)) return true;
  if (
    !/^[a-f0-9]{64}$/i.test(keyHex) ||
    bytes.length < 4096 ||
    bytes.length % 4096
  )
    return false;
  const rawKey = Uint8Array.from(keyHex.match(/../g), (s) => parseInt(s, 16));
  const password = await crypto.subtle.importKey(
    'raw',
    rawKey,
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const macBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-512',
      iterations: 2,
      salt: bytes.slice(0, 16).map((v) => v ^ 0x3a),
    },
    password,
    256,
  );
  const mac = await crypto.subtle.importKey(
    'raw',
    macBits,
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['verify'],
  );
  const page = bytes.subarray(0, 4096);
  const ciphertext = page.subarray(16, 4016);
  const iv = page.subarray(4016, 4032);
  const authenticated = new Uint8Array(ciphertext.length + 20);
  authenticated.set(ciphertext);
  authenticated.set(iv, ciphertext.length);
  new DataView(authenticated.buffer).setUint32(
    authenticated.length - 4,
    1,
    true,
  );
  return crypto.subtle.verify(
    'HMAC',
    mac,
    page.subarray(4032, 4096),
    authenticated,
  );
}

export async function decryptDatabase(bytes, keyHex, progress = () => {}) {
  if (header.every((b, i) => bytes[i] === b)) return bytes;
  if (!/^[a-f0-9]{64}$/i.test(keyHex) || !bytes.length || bytes.length % 4096)
    throw Error('Invalid pinned BA database or decryption key');
  const rawKey = Uint8Array.from(keyHex.match(/../g), (s) => parseInt(s, 16));
  const pages = bytes.length / 4096;

  // Node.js fast path: native OpenSSL AES-256-CBC with auto-padding disabled
  // avoids the dummy PKCS#7 padding encryption call and per-page WebCrypto
  // promise overhead (~180k calls for a 233 MB ExcelDB.db).
  const nodeCrypto = getNodeCrypto();
  if (nodeCrypto) {
    const salt = bytes.subarray(0, 16);
    const macSalt = new Uint8Array(16);
    for (let i = 0; i < 16; i++) macSalt[i] = salt[i] ^ 0x3a;
    const macKey = nodeCrypto.pbkdf2Sync(rawKey, macSalt, 2, 32, 'sha512');
    const result = new Uint8Array(bytes.length);
    result.set(header);
    const pageNoBuf = Buffer.allocUnsafe(4);
    for (let pageNo = 1; pageNo <= pages; pageNo++) {
      const at = (pageNo - 1) * 4096;
      const offset = pageNo === 1 ? 16 : 0;
      const page = bytes.subarray(at, at + 4096);
      const ciphertext = page.subarray(offset, 4016);
      const iv = page.subarray(4016, 4032);
      const expectedMac = page.subarray(4032, 4096);
      pageNoBuf.writeUInt32LE(pageNo, 0);
      const actualMac = nodeCrypto
        .createHmac('sha512', macKey)
        .update(page.subarray(offset, 4032))
        .update(pageNoBuf)
        .digest();
      if (!nodeCrypto.timingSafeEqual(actualMac, expectedMac))
        throw Error(`BA database authentication failed at page ${pageNo}`);
      const decipher = nodeCrypto.createDecipheriv('aes-256-cbc', rawKey, iv);
      decipher.setAutoPadding(false);
      const plain = decipher.update(ciphertext);
      result.set(plain, at + offset);
      const finalChunk = decipher.final();
      if (finalChunk.length) result.set(finalChunk, at + offset + plain.length);
      if (pageNo % 256 === 0 || pageNo === pages) progress(pageNo, pages);
    }
    return result;
  }

  return decryptDatabaseWebCrypto(bytes, rawKey, progress);
}

export async function decryptDatabaseWebCrypto(
  bytes,
  rawKey,
  progress = () => {},
) {
  const [aes, password] = await Promise.all([
    crypto.subtle.importKey('raw', rawKey, 'AES-CBC', false, [
      'encrypt',
      'decrypt',
    ]),
    crypto.subtle.importKey('raw', rawKey, 'PBKDF2', false, ['deriveBits']),
  ]);
  const macBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-512',
      iterations: 2,
      salt: bytes.slice(0, 16).map((v) => v ^ 0x3a),
    },
    password,
    256,
  );
  const mac = await crypto.subtle.importKey(
    'raw',
    macBits,
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['verify'],
  );
  const result = new Uint8Array(bytes.length);
  result.set(header);
  const pages = bytes.length / 4096;
  // Each page authenticates its ciphertext, IV, and one-based page number.
  // WebCrypto requires PKCS#7; append a correctly encrypted padding block to
  // the raw SQLCipher CBC stream before decrypting it.
  // Process independent pages in bounded batches and reuse scratch buffers
  // across batches to avoid 120k+ per-page Uint8Array allocations.
  const BATCH_SIZE = 32;
  const authScratch = Array.from({ length: BATCH_SIZE }, () => {
    const buf = new Uint8Array(4036);
    return { buf, view: new DataView(buf.buffer) };
  });
  const paddedScratch = Array.from(
    { length: BATCH_SIZE },
    () => new Uint8Array(4032),
  );
  const decryptPage = async (pageNo, slot) => {
    const at = (pageNo - 1) * 4096,
      offset = pageNo === 1 ? 16 : 0;
    const page = bytes.subarray(at, at + 4096),
      ciphertext = page.subarray(offset, 4016),
      iv = page.subarray(4016, 4032);
    const authLen = ciphertext.length + 20;
    const { buf: authFull, view: authView } = authScratch[slot];
    authFull.set(ciphertext, 0);
    authFull.set(iv, ciphertext.length);
    authView.setUint32(authLen - 4, pageNo, true);
    const authenticated = authFull.subarray(0, authLen);
    const [ok, paddingBuf] = await Promise.all([
      crypto.subtle.verify(
        'HMAC',
        mac,
        page.subarray(4032, 4096),
        authenticated,
      ),
      crypto.subtle.encrypt(
        { name: 'AES-CBC', iv: ciphertext.subarray(-16) },
        aes,
        emptyBytes,
      ),
    ]);
    if (!ok) return { pageNo, ok: false };
    const padded = paddedScratch[slot].subarray(0, ciphertext.length + 16);
    padded.set(ciphertext, 0);
    padded.set(new Uint8Array(paddingBuf), ciphertext.length);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv },
      aes,
      padded,
    );
    return { pageNo, ok: true, at, offset, plain: new Uint8Array(plain) };
  };
  for (let start = 1; start <= pages; start += BATCH_SIZE) {
    const end = Math.min(pages, start + BATCH_SIZE - 1);
    const tasks = [];
    for (let pageNo = start; pageNo <= end; pageNo++)
      tasks.push(decryptPage(pageNo, pageNo - start));
    const outcomes = await Promise.all(tasks);
    for (const item of outcomes) {
      if (!item.ok)
        throw Error(`BA database authentication failed at page ${item.pageNo}`);
      result.set(item.plain, item.at + item.offset);
    }
    if (end % 256 === 0 || end === pages) progress(end, pages);
  }
  return result;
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

const compiledSchemas = new WeakMap();

function getCompiledType(selectedSchema, typeName) {
  let typeCache = compiledSchemas.get(selectedSchema);
  if (!typeCache) {
    typeCache = new Map();
    compiledSchemas.set(selectedSchema, typeCache);
  }
  let compiled = typeCache.get(typeName);
  if (compiled) return compiled;
  const type = selectedSchema.types[typeName];
  if (!type) throw Error(`Unknown pinned BA table ${typeName}`);
  const enums = selectedSchema.enums ?? {};
  compiled = type.fields.map(({ name, field, annotation }) => {
    const enumType = enums[annotation];
    const csType = enumType?.metadata.underlying_type ?? field.cs_type;
    const isString = csType === 'System.String' || csType === 'string';
    const scalar = SCALAR_READERS[csType];
    let enumMap = null;
    if (enumType) {
      enumMap = new Map();
      for (const [memberName, memberValue] of Object.entries(enumType.members))
        if (!enumMap.has(memberValue)) enumMap.set(memberValue, memberName);
    }
    const defaultValue = field.is_vector
      ? null
      : enumMap
        ? (enumMap.get(0) ?? 0)
        : /String|string/.test(csType)
          ? null
          : csType === 'System.Boolean'
            ? false
            : 0;
    return {
      name,
      vtableOffset: 4 + field.index * 2,
      isVector: Boolean(field.is_vector),
      isString,
      csType,
      stride: scalar ? scalar[0] : 4,
      reader: scalar ? scalar[1] : null,
      enumMap,
      defaultValue,
    };
  });
  typeCache.set(typeName, compiled);
  return compiled;
}

function readFlatBufferValue(bytes, v, p, spec) {
  if (spec.isString) {
    const start = p + v.getUint32(p, true);
    const length = v.getUint32(start, true);
    return utf8Fatal.decode(bytes.subarray(start + 4, start + 4 + length));
  }
  if (!spec.reader) throw Error(`Unsupported pinned BA scalar ${spec.csType}`);
  const value = spec.reader(v, p);
  return spec.enumMap ? (spec.enumMap.get(value) ?? value) : value;
}

export function decodeRow(bytes, typeName, selectedSchema = schema) {
  const fields = getCompiledType(selectedSchema, typeName);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const root = v.getUint32(0, true);
  const vt = root - v.getInt32(root, true);
  const vtSize = v.getUint16(vt, true);
  const result = {};
  for (let i = 0; i < fields.length; i++) {
    const spec = fields[i];
    const relative =
      spec.vtableOffset < vtSize
        ? v.getUint16(vt + spec.vtableOffset, true)
        : 0;
    if (!relative) {
      result[spec.name] = spec.isVector ? [] : spec.defaultValue;
    } else if (spec.isVector) {
      const pos = root + relative;
      const start = pos + v.getUint32(pos, true);
      const count = v.getUint32(start, true);
      const out = new Array(count);
      const base = start + 4;
      const stride = spec.stride;
      for (let j = 0; j < count; j++)
        out[j] = readFlatBufferValue(bytes, v, base + j * stride, spec);
      result[spec.name] = out;
    } else {
      result[spec.name] = readFlatBufferValue(bytes, v, root + relative, spec);
    }
  }
  return result;
}

export async function exportDatabaseChapter(bytes, config, group, progress) {
  const cached = await cachedDatabaseChapter(group, config);
  if (cached) return voiceNames(cached, config);
  const plain = await decryptDatabase(bytes, config.key, progress);
  const selectedSchema = baDatabaseSchema(config);
  const SQL = await loadSqlJs();
  const db = new SQL.Database(plain);
  try {
    const statement = db.prepare(
      'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY GroupId, rowid',
    );
    let content = [],
      currentGroup = null,
      selected = null;
    const publish = async () => {
      if (currentGroup == null) return;
      const source = { GroupId: currentGroup, content };
      await cacheDatabasePart(currentGroup, source, config);
      if (currentGroup === group) selected = source;
    };
    try {
      while (statement.step()) {
        const [rowGroup, blob] = statement.get();
        if (rowGroup !== currentGroup) {
          await publish();
          content = [];
          currentGroup = rowGroup;
        }
        const row = decodeRow(blob, 'ScenarioScriptExcel', selectedSchema);
        if (row.TeenMode) continue;
        if (row.GroupId !== rowGroup)
          throw Error('Original BA database group mismatch');
        content.push(row);
      }
      await publish();
    } finally {
      statement.free();
    }
    if (!selected?.content.length)
      throw Error(`Missing original BA scenario ${group}`);
    const names = db.exec(
      'SELECT Bytes FROM ScenarioCharacterNameDBSchema ORDER BY rowid',
    )[0];
    const result = {
      source: selected,
      names: {
        DataList: names.values.map(([blob]) =>
          decodeRow(blob, 'ScenarioCharacterNameExcel', selectedSchema),
        ),
      },
    };
    await cacheDatabasePart('characters', result.names, config);
    return voiceNames(result, config);
  } finally {
    db.close();
  }
}
function voiceNames(result, config) {
  for (const row of result.source.content)
    if (row.VoiceId) row.VoiceJp = config.voiceNames?.[row.VoiceId] ?? '';
  return result;
}
