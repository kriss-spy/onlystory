import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { resolve } from 'node:path';
import {
  SourceDownloader,
  validateAllowlistedUrl,
} from '../desktop/source-downloader.cjs';
import gl from './ba-gl-schema-1.93.json' with { type: 'json' };
import jp from './ba-jp-schema-1.73.json' with { type: 'json' };

// Same versioned originals as the bundled JP and Global import recipes.
const glInfo = 'https://nxm-eu-bagl.nexon.com/patch/server_info.json';
const glRoot =
  'https://ba.dn.nexoncdn.co.kr/com.nexon.bluearchive/14458de2094747e5/Preload';
const jpRoot =
  'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi';
const jpInfo =
  'https://yostar-serverinfo.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi.json';
const hosts = new Set([
  'prod-clientpatch.bluearchiveyostar.com',
  'yostar-serverinfo.bluearchiveyostar.com',
  'ba.dn.nexoncdn.co.kr',
  'nxm-eu-bagl.nexon.com',
  'nxm-us-bagl.nexon.com',
  'nxm-kr-bagl.nexon.com',
  'nxm-tw-bagl.nexon.com',
]);

function catalogUrl(value) {
  const url = validateAllowlistedUrl(value, hosts);
  if (url.search || url.hash || !/^\/[\w./-]+$/.test(url.pathname)) return;
  if (url.hostname === 'yostar-serverinfo.bluearchiveyostar.com')
    return /^\/[\w-]+\.json$/.test(url.pathname) ? url : undefined;
  if (url.hostname.startsWith('nxm-'))
    return url.pathname === '/patch/server_info.json' ? url : undefined;
  if (/\/TableBundles\/TableCatalog\.(json|bytes)$/.test(url.pathname))
    return url;
}

// Yostar's binary table index begins with a dictionary of individual files.
// Read only the ExcelDB entry, ignoring the patch packs that follow it.
export function excelFromTableBytes(data) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  const int = () => {
    const n = bytes.readInt32LE(pos);
    pos += 4;
    return n;
  };
  function string() {
    const n = int();
    if (n === -1) return '';
    if (n < 0) pos += 4;
    const end = pos + (n < 0 ? ~n : 2 * n);
    if (end > bytes.length) throw Error('Truncated Blue Archive table index.');
    const text = bytes.toString(n < 0 ? 'utf8' : 'utf16le', pos, end);
    pos = end;
    return text;
  }
  if (bytes[pos++] !== 2) throw Error('Unsupported Blue Archive table index.');
  const count = int();
  for (let i = 0; i < count; i++) {
    const key = string();
    if (bytes[pos++] !== 8) throw Error('Invalid Blue Archive table record.');
    const name = string();
    const size = Number(bytes.readBigInt64LE(pos));
    const crc = Number(bytes.readBigInt64LE(pos + 8));
    pos += 20;
    const members = int();
    for (let m = 0; m < members; m++) string();
    if (key === 'ExcelDB.db' && name === key)
      return { Name: name, Size: size, Crc: crc };
  }
  throw Error('ExcelDB.db is missing from the Blue Archive table index.');
}

export function baLibraryServer(
  downloader = new SourceDownloader(resolve('.cache/ba-sync'), []),
) {
  // Only files named by a catalog read by this server can enter the disk cache.
  // Never trust a browser-supplied checksum, file name, or download URL.
  const databases = new Map();
  async function metadata(url) {
    const { bytes } = await downloader.fetchAllowlisted(url, {
      maxBytes: 32 * 1024 * 1024,
    });
    return url.endsWith('.bytes')
      ? { Table: { 'ExcelDB.db': excelFromTableBytes(bytes) } }
      : JSON.parse(new TextDecoder().decode(bytes));
  }
  async function catalog(url) {
    if (!url.includes('/TableBundles/')) {
      try {
        return await metadata(url);
      } catch (error) {
        // Server-info links can expire before the matching CDN data. Never
        // silently replace a custom configuration with a bundled snapshot.
        if (url === glInfo)
          return {
            resourceBaseUrl: glRoot,
            version: `Global snapshot ${gl.gameVersion}`,
          };
        if (url !== jpInfo || !/HTTP (403|404)/.test(error.message))
          throw error;
        return {
          resourceBaseUrl: jpRoot,
          version: `JP snapshot ${jp.gameVersion}`,
        };
      }
    }
    let table;
    if (url === glRoot + '/TableBundles/TableCatalog.json') {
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
    const entry = table?.Table?.['ExcelDB.db'];
    if (!entry || (entry.Name && entry.Name !== 'ExcelDB.db'))
      throw Error('Blue Archive catalog is missing ExcelDB.db.');
    const dbUrl = new URL('ExcelDB.db', url).href;
    const spec = {
      url: dbUrl,
      bytes: Number(entry.Size),
      crc: String(entry.Crc),
      ...(dbUrl === jpRoot + '/TableBundles/ExcelDB.db'
        ? { sha256: jp.databaseSha256 }
        : {}),
      ...(dbUrl === glRoot + '/TableBundles/ExcelDB.db'
        ? { sha256: gl.databaseSha256 }
        : {}),
    };
    if (
      !Number.isSafeInteger(spec.bytes) ||
      spec.bytes <= 0 ||
      spec.bytes > 512 * 1024 * 1024 ||
      !/^\d{1,10}$/.test(spec.crc) ||
      Number(spec.crc) > 0xffffffff
    )
      throw Error('Invalid Blue Archive database size or checksum.');
    if (databases.size >= 16) databases.delete(databases.keys().next().value);
    databases.set(dbUrl, spec);
    return table;
  }
  return async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') return json(405, { error: 'GET required.' });
    if (pathname === '/api/ba/capabilities.json')
      return json(200, { blueArchiveSync: true });
    if (
      req.headers['x-onlystory-sync'] !== '1' ||
      (req.headers['sec-fetch-site'] &&
        req.headers['sec-fetch-site'] !== 'same-origin')
    )
      return json(403, { error: 'Onlystory same-origin sync required.' });
    const url = searchParams.get('url');
    try {
      if (pathname === '/api/ba/catalog') {
        let target;
        try {
          target = catalogUrl(url);
        } catch {}
        if (!target)
          return json(400, { error: 'Unsupported Blue Archive catalog URL.' });
        return json(200, await catalog(target.href));
      }
      if (pathname !== '/api/ba/database')
        return json(404, { error: 'Unknown sync request.' });
      const spec = databases.get(url);
      if (
        !spec ||
        String(spec.bytes) !== searchParams.get('bytes') ||
        spec.crc !== searchParams.get('crc')
      )
        return json(409, {
          error: 'Blue Archive catalog changed. Please sync again.',
        });
      const verified = await downloader.ensureCatalogAsset(spec);
      if (res.destroyed) return;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': verified.bytes,
      });
      await pipeline(createReadStream(verified.file), res);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      json(502, { error: `Blue Archive sync failed. ${error.message}` });
    }
  };
}
