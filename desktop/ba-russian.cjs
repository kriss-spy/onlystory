const { createHash } = require('node:crypto');
const pinned = require('./ba-russian.json');
const releaseHosts = new Set([
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com',
]);

// Only accept a version. The renderer cannot choose a host, path or hash.
async function downloadBaRussian(signal, version = pinned.version) {
  let pack = pinned;
  if (version !== pinned.version) {
    const { russianReleases, validRussianVersion } =
      await import('./ba-russian-release.mjs');
    if (!validRussianVersion(version))
      throw Error('Invalid translation version');
    pack = (await russianReleases()).find((r) => r.version === version);
    if (!pack) throw Error('Unknown translation version');
  }
  const timeout = AbortSignal.timeout(60000);
  const options = {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'manual',
  };
  let response = await fetch(pack.url, options);
  if (response.status === 302) {
    await response.body?.cancel();
    const target = new URL(response.headers.get('location'));
    if (!releaseHosts.has(target.origin) || target.username || target.password)
      throw Error('Unexpected translation release host.');
    response = await fetch(target, options);
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error(`Translation download failed (HTTP ${response.status}).`);
  }
  const bytes = new Uint8Array(pack.bytes);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.byteLength > bytes.length)
      throw Error('Translation exceeds the expected size.');
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (
    offset !== bytes.length ||
    createHash('sha256').update(bytes).digest('hex') !== pack.sha256
  )
    throw Error('Translation checksum mismatch.');
  return bytes;
}

async function serveBaRussian(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') return res.writeHead(405).end();
  if (
    req.headers['x-onlystory-sync'] !== '1' ||
    (req.headers['sec-fetch-site'] &&
      req.headers['sec-fetch-site'] !== 'same-origin')
  )
    return res.writeHead(403).end();
  const params = new URL(req.url, 'http://localhost').searchParams;
  const version = params.get('version') ?? undefined;
  if (
    params.size &&
    (params.size !== 1 ||
      !(await import('./ba-russian-release.mjs')).validRussianVersion(version))
  )
    return res.writeHead(400).end();
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const bytes = await downloadBaRussian(controller.signal, version);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': bytes.byteLength,
    });
    res.end(bytes);
  } catch {
    if (!res.destroyed) res.writeHead(502).end('Translation download failed.');
  }
}

module.exports = { downloadBaRussian, serveBaRussian };
