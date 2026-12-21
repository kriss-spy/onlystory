import gl from '../../../scripts/ba-gl-schema-1.93.json' with { type: 'json' };
import jp from '../../../scripts/ba-jp-schema-1.73.json' with { type: 'json' };

// Same versioned originals as the bundled JP and Global import recipes.
const glInfo = 'https://nxm-eu-bagl.nexon.com/patch/server_info.json';
const glRoot =
  'https://ba.dn.nexoncdn.co.kr/com.nexon.bluearchive/14458de2094747e5/Preload';
const jpRoot =
  'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi';
const jpInfo =
  'https://yostar-serverinfo.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi.json';
// Yostar's binary table index begins with a dictionary of individual files.
// Read only the ExcelDB entry, ignoring the patch packs that follow it.
export function excelFromTableBytes(data) {
  const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const utf8 = new TextDecoder();
  const utf16 = new TextDecoder('utf-16le');
  let pos = 0;
  const int = () => {
    const n = bytes.getInt32(pos, true);
    pos += 4;
    return n;
  };
  function string() {
    const n = int();
    if (n === -1) return '';
    if (n < 0) pos += 4;
    const end = pos + (n < 0 ? ~n : 2 * n);
    if (end > bytes.byteLength)
      throw Error('Truncated Blue Archive table index.');
    const text = (n < 0 ? utf8 : utf16).decode(data.subarray(pos, end));
    pos = end;
    return text;
  }
  if (bytes.getUint8(pos++) !== 2)
    throw Error('Unsupported Blue Archive table index.');
  const count = int();
  for (let i = 0; i < count; i++) {
    const key = string();
    if (bytes.getUint8(pos++) !== 8)
      throw Error('Invalid Blue Archive table record.');
    const name = string();
    const size = Number(bytes.getBigInt64(pos, true));
    const crc = Number(bytes.getBigInt64(pos + 8, true));
    pos += 20;
    const members = int();
    for (let m = 0; m < members; m++) string();
    if (key === 'ExcelDB.db' && name === key)
      return { Name: name, Size: size, Crc: crc };
  }
  throw Error('ExcelDB.db is missing from the Blue Archive table index.');
}

export function pinnedDatabaseSha256(url) {
  if (url === jpRoot + '/TableBundles/ExcelDB.db') return jp.databaseSha256;
  if (url === glRoot + '/TableBundles/ExcelDB.db') return gl.databaseSha256;
}

// Both transports enforce their own URL policies and response size limits.
// Match only the bundled server-info addresses, never a custom endpoint.
export async function readBaMetadata(url, readBytes, allowSnapshot = true) {
  async function metadata(target) {
    const bytes = await readBytes(target);
    return target.endsWith('.bytes')
      ? { Table: { 'ExcelDB.db': excelFromTableBytes(bytes) } }
      : JSON.parse(new TextDecoder().decode(bytes));
  }
  if (!url.includes('/TableBundles/')) {
    try {
      return await metadata(url);
    } catch (error) {
      // Server-info links can expire before the matching CDN data. Never
      // silently replace a custom configuration with a bundled snapshot.
      if (!allowSnapshot || error.name === 'AbortError') throw error;
      if (url === glInfo)
        return {
          resourceBaseUrl: glRoot,
          version: `Global snapshot ${gl.gameVersion}`,
        };
      if (url !== jpInfo || !/HTTP (403|404)/.test(error.message)) throw error;
      return {
        resourceBaseUrl: jpRoot,
        version: `JP snapshot ${jp.gameVersion}`,
      };
    }
  }
  let table;
  if (allowSnapshot && url === glRoot + '/TableBundles/TableCatalog.json') {
    // Nexon publishes this database without a readable table index.
    table = {
      Table: {
        'ExcelDB.db': {
          Name: 'ExcelDB.db',
          Size: 329715712,
          Crc: 3999106032,
        },
      },
    };
  } else if (url === jpRoot + '/TableBundles/TableCatalog.json') {
    table = await metadata(jpRoot + '/TableBundles/TableCatalog.bytes');
  } else {
    try {
      table = await metadata(url);
    } catch (error) {
      if (!url.endsWith('.json') || !/HTTP (403|404)/.test(error.message))
        throw error;
      table = await metadata(url.replace(/\.json$/, '.bytes'));
    }
  }
  return table;
}
