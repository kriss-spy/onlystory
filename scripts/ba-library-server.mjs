import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { resolve } from 'node:path';
import cnSnapshot from '../desktop/cn-snapshot.json' with { type: 'json' };
import { serveBaRussian } from '../desktop/ba-russian.cjs';
import {
  SourceDownloader,
  validateAllowlistedUrl,
} from '../desktop/source-downloader.cjs';
import {
  baSqlCipherKeyUrl,
  parseBaSqlCipherKey,
  pinnedDatabaseSha256,
  readBaMetadata,
} from '../src/downloads/ba/catalog-metadata.mjs';
export { excelFromTableBytes } from '../src/downloads/ba/catalog-metadata.mjs';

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

export function baLibraryServer(
  downloader = new SourceDownloader(resolve('.cache/ba-sync'), []),
) {
  // Accept only the bundled CN pin or entries from a server-read catalog.
  // Never trust a browser-supplied checksum, file name, or download URL.
  const databases = new Map();
  async function catalog(url, allowSnapshot) {
    const table = await readBaMetadata(
      url,
      async (target) => {
        const { bytes } = await downloader.fetchAllowlisted(target, {
          maxBytes: 32 * 1024 * 1024,
        });
        return bytes;
      },
      allowSnapshot,
    );
    if (!url.includes('/TableBundles/')) return table;
    const entry = table?.Table?.['ExcelDB.db'];
    if (!entry || (entry.Name && entry.Name !== 'ExcelDB.db'))
      throw Error('Blue Archive catalog is missing ExcelDB.db.');
    const dbUrl = new URL('ExcelDB.db', url).href;
    const sha256 = pinnedDatabaseSha256(dbUrl);
    const spec = {
      url: dbUrl,
      bytes: Number(entry.Size),
      crc: String(entry.Crc),
      ...(sha256 ? { sha256 } : {}),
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
    if (pathname === '/api/ba/russian') return serveBaRussian(req, res);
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
        return json(
          200,
          await catalog(target.href, searchParams.get('custom') !== '1'),
        );
      }
      if (pathname === '/api/ba/key') {
        const region = searchParams.get('region');
        if (region !== 'jp' && region !== 'gl')
          return json(400, { error: 'Unsupported Blue Archive region.' });
        const { bytes } = await downloader.fetchAllowlisted(
          baSqlCipherKeyUrl(region),
          { maxBytes: 256 },
        );
        return json(200, { key: parseBaSqlCipherKey(bytes) });
      }
      if (pathname !== '/api/ba/database')
        return json(404, { error: 'Unknown sync request.' });
      const spec = url === cnSnapshot.url ? cnSnapshot : databases.get(url);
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
