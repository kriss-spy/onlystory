import gl from '../../../scripts/ba-gl-schema-1.93.json' with { type: 'json' };
import jp from '../../../scripts/ba-jp-schema-1.73.json' with { type: 'json' };

// Same versioned originals as the bundled JP and Global import recipes.
const glInfo = 'https://nxm-eu-bagl.nexon.com/patch/server_info.json';
export const glRoot =
  'https://ba.dn.nexoncdn.co.kr/com.nexon.bluearchive/14458de2094747e5/Preload';
const glSnapshot = {
  resourceBaseUrl: glRoot,
  version: `Global snapshot ${gl.gameVersion}`,
};
const jpRoot =
  'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi';
// The client supplies a separate server-info filename. Patch directory
// names are not server-info IDs, and older client URLs can still return 200.
export const jpRelease = '1.76';
export const jpInfo =
  'https://yostar-serverinfo.bluearchiveyostar.com/r99_76_okp0yx27l2ax06hqiz5w.json';
export const jpSnapshot = {
  resourceBaseUrl: jpRoot,
  version: `JP snapshot ${jp.gameVersion}`,
};
const noticeIndex =
  'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json';
const sqlCipherKeyBase = 'https://ba.zmkimu.com/';

export function baSqlCipherKeyUrl(region) {
  if (region !== 'jp' && region !== 'gl')
    throw Error(`Unsupported Blue Archive region: ${region}`);
  return sqlCipherKeyBase + region;
}

export function parseBaSqlCipherKey(bytes) {
  const key = new TextDecoder().decode(bytes).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(key))
    throw Error('Invalid Blue Archive database key response.');
  return key;
}

async function currentJpInfo(metadata, readBytes) {
  const notice = await metadata(noticeIndex);
  const client =
    notice?.LatestAndroidClientVersion ?? notice?.LatestClientVersion;
  if (typeof client !== 'string') return jpSnapshot;
  const release = /^(\d+\.\d+)\.\d+$/.exec(client)?.[1];
  if (!release) return jpSnapshot;

  let url = jpInfo;
  if (release !== jpRelease) {
    // On client rotation, use the public Android config only as a pointer.
    // The store build may differ from Yostar's minimum client build.
    const base = 'https://ba.pokeguy.dev/com.YostarJP.BlueArchive/';
    const build = new TextDecoder()
      .decode(await readBytes(base + 'version.txt'))
      .trim();
    if (!/^\d+\.\d+\.\d+$/.test(build) || !build.startsWith(release + '.'))
      return jpSnapshot;
    const config = await metadata(base + build + '/GameMainConfig.json');
    url = config?.ServerInfoDataUrl;
    if (
      typeof url !== 'string' ||
      !/^https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json$/.test(
        url,
      )
    )
      return jpSnapshot;
  }

  const info = await metadata(url);
  if (!Array.isArray(info?.ConnectionGroups)) return jpSnapshot;
  const group = info.ConnectionGroups.find((g) => g?.Name === 'Prod-Audit');
  if (
    group?.IsLivePublished !== true ||
    !Array.isArray(group.OverrideConnectionGroups)
  )
    return jpSnapshot;
  const root = group.OverrideConnectionGroups.findLast(
    (g) => g?.Name === release,
  )?.AddressablesCatalogUrlRoot;
  if (
    typeof root !== 'string' ||
    root.replace(/\/$/, '') === jpRoot ||
    !/^https:\/\/prod-clientpatch\.bluearchiveyostar\.com\/[\w-]+\/?$/.test(
      root,
    )
  )
    return jpSnapshot;
  return { resourceBaseUrl: root, version: 'JP ' + release };
}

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

export function isMissingBaMetadata(error) {
  return (
    error?.name !== 'AbortError' && /HTTP (403|404)\b/.test(error?.message)
  );
}

// Nexon's discovery host can stall while its CDN is reachable. Bound only
// this lookup. Native IPC cannot cancel a single request, so ignore its late
// response without interrupting other downloads.
async function currentGlInfo(metadata, signal) {
  signal?.throwIfAborted();
  let timer, cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => resolve(glSnapshot), 5000);
      metadata(glInfo).then(resolve, reject);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'AbortError' || error?.code === 'ABORTED') throw error;
    return glSnapshot;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// Both transports enforce their own URL policies and response size limits.
// Match only the bundled server-info addresses, never a custom endpoint.
export async function readBaMetadata(
  url,
  readBytes,
  allowSnapshot = true,
  signal,
) {
  async function metadata(target) {
    const bytes = await readBytes(target);
    return target.endsWith('.bytes')
      ? { Table: { 'ExcelDB.db': excelFromTableBytes(bytes) } }
      : JSON.parse(new TextDecoder().decode(bytes));
  }
  if (!url.includes('/TableBundles/')) {
    if (allowSnapshot && url === glInfo) return currentGlInfo(metadata, signal);
    if (!allowSnapshot || url !== jpInfo) return metadata(url);
    try {
      return await currentJpInfo(metadata, readBytes);
    } catch (error) {
      if (!isMissingBaMetadata(error)) throw error;
      return jpSnapshot;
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
    try {
      table = await metadata(jpRoot + '/TableBundles/TableCatalog.bytes');
    } catch (error) {
      if (!allowSnapshot || !isMissingBaMetadata(error)) throw error;
      // Maintenance can also block the pinned index. Its verified database
      // may already be in the local cache. The SHA-256 pin still applies.
      table = {
        Table: {
          'ExcelDB.db': {
            Name: 'ExcelDB.db',
            Size: 219500544,
            Crc: 1754775223,
          },
        },
      };
    }
  } else {
    try {
      table = await metadata(url);
    } catch (error) {
      if (!url.endsWith('.json') || !isMissingBaMetadata(error)) throw error;
      table = await metadata(url.replace(/\.json$/, '.bytes'));
    }
  }
  return table;
}
