const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { crc32 } = require('node:zlib');
const baCnSnapshot = require('./cn-snapshot.json');

const BA_CN_HOST = new URL(baCnSnapshot.url).hostname;
const BA_GL_HOSTS = new Set(['ba.dn.nexoncdn.co.kr']);
const GFL1_CDN_HOSTS = new Set([
  'gfus-cdn.sunborngame.com',
  'gf-cn.cdn.sunborngame.com',
]);

const ALLOWED_UPSTREAM_HOSTS = Object.freeze([
  'storage.sekai.best',
  'raw.githubusercontent.com',
  'prod-clientpatch.bluearchiveyostar.com',
  'yostar-serverinfo.bluearchiveyostar.com',
  'prod-noticeindex.bluearchiveyostar.com',
  'ba.pokeguy.dev',
  'ba.zmkimu.com',
  'ba.dn.nexoncdn.co.kr',
  BA_CN_HOST,
  'yuuka.cdn.diyigemt.com',
  'nxm-eu-bagl.nexon.com',
  'nxm-us-bagl.nexon.com',
  'nxm-kr-bagl.nexon.com',
  'nxm-tw-bagl.nexon.com',
  'pub-api.bluearchive.jp',
  ...GFL1_CDN_HOSTS,
]);

const ALLOWED_HOST_SET = new Set(ALLOWED_UPSTREAM_HOSTS);

const GITHUB_RAW_ALLOWED_PREFIXES = [
  '/Sekai-World/',
  '/ba-archive/',
  '/gf-data-tools/',
];

const DEFAULT_FETCH_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_ASSET_MAX_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const BA_JP_PATCH_HOST = 'prod-clientpatch.bluearchiveyostar.com';
const BA_JP_NOTICE_URL =
  'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json';
const BA_MAINTENANCE_CACHE_MS = 60_000;

function parseJstTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) return NaN;
  return Date.parse(trimmed + '+09:00');
}

function activeBaJpMaintenance(notice, now = Date.now()) {
  const maintenance = notice?.Maintenance;
  if (!maintenance || typeof maintenance !== 'object') return null;
  const startMs = parseJstTimestamp(maintenance.StartDate);
  const endMs = parseJstTimestamp(maintenance.EndDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (now < startMs || now >= endMs) return null;
  const endLabel =
    maintenance.EndDate.trim().slice(0, 16).replace('T', ' ') + ' JST';
  return { startMs, endMs, endLabel };
}

async function writeAll(handle, chunk) {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(
      chunk,
      offset,
      chunk.byteLength - offset,
    );
    if (bytesWritten <= 0) throw Error('Short write while saving source file.');
    offset += bytesWritten;
  }
}

function computeCrc32(bytes) {
  return crc32(bytes);
}

function isIpOrLocalHostname(hostname) {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  )
    return true;
  // IPv6 literal (bracketed or raw)
  if (lower.includes(':') || lower.startsWith('[') || lower.endsWith(']'))
    return true;
  // IPv4 dotted quad or numeric/hex/octal single-integer IP literal
  if (/^(?:\d+\.){1,3}\d+$/.test(lower)) return true;
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(lower)) return true;
  return false;
}

function validateAllowlistedUrl(urlString, allowedHosts = ALLOWED_HOST_SET) {
  if (typeof urlString !== 'string' || !urlString.trim())
    throw Error('Invalid upstream URL.');
  if (/[\x00-\x1f\x7f\\]/.test(urlString))
    throw Error('Upstream URL contains forbidden characters.');
  // Reject dot-segment traversal and encoded traversal before WHATWG URL normalizes them away.
  const rawAfterAuthority = urlString.replace(
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/,
    '',
  );
  const rawPathBeforeQuery = rawAfterAuthority.split(/[?#]/, 1)[0];
  if (/(?:%2e|%2f|%5c|%00)/i.test(rawPathBeforeQuery))
    throw Error('Upstream URL path contains forbidden encoded traversal.');
  if (rawPathBeforeQuery.split('/').some((seg) => seg === '.' || seg === '..'))
    throw Error('Upstream URL path traversal is not allowed.');
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw Error('Malformed upstream URL.');
  }
  if (parsed.protocol !== 'https:') throw Error('Upstream URL must use HTTPS.');
  if (parsed.username || parsed.password)
    throw Error('Upstream URL must not include credentials.');
  if (parsed.port && parsed.port !== '443')
    throw Error('Upstream URL must use standard HTTPS port.');
  const hostname = parsed.hostname.toLowerCase();
  if (isIpOrLocalHostname(hostname))
    throw Error('Upstream URL must not target local or IP addresses.');
  if (!allowedHosts.has(hostname))
    throw Error(`Upstream host is not allowlisted: ${hostname}`);

  // Reject path traversal in raw or percent-encoded path segments
  const rawPath = parsed.pathname;
  if (/(?:%2e|%2f|%5c|%00)/i.test(rawPath))
    throw Error('Upstream URL path contains forbidden encoded traversal.');
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    throw Error('Upstream URL path has invalid percent-encoding.');
  }
  if (decodedPath.includes('\\') || decodedPath.includes('\0'))
    throw Error('Upstream URL path contains forbidden characters.');
  for (const segment of decodedPath.split('/')) {
    if (segment === '.' || segment === '..')
      throw Error('Upstream URL path traversal is not allowed.');
  }
  if (hostname === BA_CN_HOST && parsed.href !== baCnSnapshot.url)
    throw Error('Unsupported Blue Archive CN database URL.');
  if (
    (hostname === 'prod-noticeindex.bluearchiveyostar.com' &&
      parsed.href !==
        'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json') ||
    (hostname === 'ba.pokeguy.dev' &&
      !/^https:\/\/ba\.pokeguy\.dev\/com\.YostarJP\.BlueArchive\/(version\.txt|\d+\.\d+\.\d+\/GameMainConfig\.json)$/.test(
        parsed.href,
      )) ||
    (hostname === 'ba.zmkimu.com' &&
      !/^https:\/\/ba\.zmkimu\.com\/(jp|gl)$/.test(parsed.href))
  )
    throw Error('Unsupported Blue Archive metadata URL.');
  if (hostname === 'raw.githubusercontent.com') {
    const allowedPrefix = GITHUB_RAW_ALLOWED_PREFIXES.some((prefix) =>
      decodedPath.startsWith(prefix),
    );
    if (!allowedPrefix)
      throw Error(
        `GitHub raw repository path is not allowlisted: ${decodedPath}`,
      );
  }
  return parsed;
}

const TRANSIENT_CONNECTION_ERRORS = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);

// Retry only before receiving headers. Keep a single deadline across attempts
// and leave HTTP responses, redirects and body verification to the caller.
async function fetchWithConnectionRetry(url, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await fetch(url, { redirect: 'manual', signal });
    } catch (error) {
      signal.throwIfAborted();
      const code = error.cause?.code ?? error.code;
      if (attempt >= 2 || !TRANSIENT_CONNECTION_ERRORS.has(code)) throw error;
      await delay(500 * 3 ** attempt, undefined, { signal });
    }
  }
}

async function fetchAllowlistedResponse(
  urlString,
  signal,
  timeoutMs = 120000,
  allowedHosts = ALLOWED_HOST_SET,
) {
  let currentUrl = validateAllowlistedUrl(urlString, allowedHosts).href;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchWithConnectionRetry(currentUrl, deadline);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS)
        throw Error('Too many or invalid redirects from upstream host.');
      const next = new URL(location, currentUrl);
      // A client-config mirror may suggest an official server-info filename.
      // It must never supply the response to an official catalog request.
      const from = new URL(currentUrl);
      if (from.hostname === BA_CN_HOST || next.hostname === BA_CN_HOST)
        throw Error('Unexpected Blue Archive CN database redirect.');
      if (
        from.hostname !== next.hostname &&
        ([from.hostname, next.hostname].includes('ba.pokeguy.dev') ||
          [from.hostname, next.hostname].includes('ba.zmkimu.com'))
      )
        throw Error('Unexpected Blue Archive config redirect.');
      currentUrl = validateAllowlistedUrl(next.href, allowedHosts).href;
      continue;
    }
    return response;
  }
  throw Error('Upstream redirect limit exceeded.');
}

async function hashFile(file, signal, catalogSpec) {
  const md5 = catalogSpec?.md5 ? createHash('md5') : null;
  const sha1 = catalogSpec?.sha1 ? createHash('sha1') : null;
  const hash = createHash('sha256');
  let crc = 0;
  let bytes = 0;
  const stream = createReadStream(file);
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      bytes += chunk.byteLength;
      hash.update(chunk);
      sha1?.update(chunk);
      md5?.update(chunk);
      if (catalogSpec) crc = crc32(chunk, crc);
    }
  } finally {
    stream.destroy();
  }
  const sha256 = hash.digest('hex');
  if (!catalogSpec) return { bytes, sha256 };
  return {
    bytes,
    sha256,
    sha1: sha1?.digest('hex'),
    md5: md5?.digest('hex'),
    crc,
  };
}

function parseExpectedCrc(value) {
  if (value === undefined || value === null || value === '') return null;
  const parsed =
    typeof value === 'number'
      ? value
      : /^\d+$/.test(String(value))
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 0xffffffff)
    throw Error('Invalid catalog CRC32 checksum.');
  return parsed >>> 0;
}

function matchesCatalogChecksums(spec, actual) {
  return (
    (spec.crc === null || actual.crc === spec.crc) &&
    (!spec.sha256 || actual.sha256 === spec.sha256) &&
    (!spec.sha1 || actual.sha1 === spec.sha1) &&
    (!spec.md5 || actual.md5 === spec.md5)
  );
}

function isIdentityResponse(response) {
  const encoding = response.headers.get('content-encoding');
  return encoding === null || encoding.toLowerCase() === 'identity';
}

function pinnedResumeTag(response, total) {
  const etag = response.headers.get('etag');
  // Only a strong entity tag for a complete, untransformed representation can
  // identify a prefix. Never forward a redirect target's tag to another URL.
  if (
    response.status === 200 &&
    !response.redirected &&
    isIdentityResponse(response) &&
    !response.headers.has('content-range') &&
    response.headers.get('content-length') === String(total) &&
    /^"[!#-~\x80-\xff]*"$/.test(etag)
  )
    return etag;
  return null;
}

function validPinnedResponse(response, resume, total) {
  if (!resume) return response.status === 200;
  if (response.redirected || !isIdentityResponse(response)) return false;
  const length = response.headers.get('content-length');
  if (response.status === 200)
    return (
      !response.headers.has('content-range') &&
      (length === null || length === String(total))
    );
  return (
    response.headers.get('etag') === resume.etag &&
    length === String(total - resume.bytes) &&
    response.headers.get('content-range') ===
      `bytes ${resume.bytes}-${total - 1}/${total}`
  );
}

class SourceDownloader {
  constructor(directory, inputs) {
    this.directory = directory;
    this.dynamicDirectory = path.join(directory, 'dynamic');
    // Chapter recipes use a subset of one shared source manifest. IDs must not
    // depend on a source's position inside the selected chapter's input list.
    this.inputs = new Map();
    for (const input of inputs) {
      if (
        !Number.isSafeInteger(input.id) ||
        input.id < 0 ||
        this.inputs.has(input.id)
      )
        throw Error('Invalid or duplicate original file ID.');
      this.inputs.set(input.id, input);
    }
    this.pending = new Map();
    this.verified = new Map();
    this.dynamicPending = new Map();
    this.dynamicVerified = new Map();
    this.baMaintenanceCache = null;
    this.baMaintenancePending = null;
    this.controller = new AbortController();
  }
  cancel() {
    this.controller.abort();
    this.pending.clear();
    this.dynamicPending.clear();
    this.baMaintenancePending = null;
    this.controller = new AbortController();
  }
  async checkBaJpMaintenance(signal) {
    const now = Date.now();
    if (
      this.baMaintenanceCache &&
      now - this.baMaintenanceCache.checkedAt < BA_MAINTENANCE_CACHE_MS
    ) {
      return activeBaJpMaintenance(this.baMaintenanceCache.notice, now);
    }
    if (!this.baMaintenancePending) {
      const checkSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
        : AbortSignal.timeout(5000);
      const pending = (async () => {
        try {
          const response = await fetch(BA_JP_NOTICE_URL, {
            redirect: 'manual',
            signal: checkSignal,
          });
          if (!response.ok) return null;
          const notice = await response.json();
          this.baMaintenanceCache = { checkedAt: Date.now(), notice };
          return notice;
        } catch (error) {
          if (error?.name === 'AbortError' && signal?.aborted) throw error;
          return null;
        }
      })().finally(() => {
        if (this.baMaintenancePending === pending)
          this.baMaintenancePending = null;
      });
      this.baMaintenancePending = pending;
    }
    const notice = await this.baMaintenancePending;
    return activeBaJpMaintenance(notice, Date.now());
  }
  async formatDownloadError(filename, urlString, status, lastError, signal) {
    let hostname = '';
    try {
      hostname = new URL(urlString).hostname.toLowerCase();
    } catch {}
    if (status === 403 && hostname === BA_JP_PATCH_HOST) {
      const maintenance = await this.checkBaJpMaintenance(signal);
      if (maintenance) {
        return `${filename}: Blue Archive JP is undergoing scheduled maintenance (until ${maintenance.endLabel}) and its asset server returned HTTP 403. Retry after maintenance to reuse verified files.`;
      }
      return `${filename}: Blue Archive JP's asset server returned HTTP 403. It may be under maintenance or blocking requests from your network or region. Retry later to reuse verified files.`;
    }
    return `${filename}: ${lastError?.message || 'Download failed'}. Retry to reuse verified files.`;
  }
  ensure(id) {
    if (!Number.isSafeInteger(id) || !this.inputs.has(id))
      return Promise.reject(Error('Unknown original file.'));
    if (this.pending.has(id)) return this.pending.get(id);
    const signal = this.controller.signal;
    const job = this.loadFile(this.inputs.get(id), signal).finally(() => {
      if (this.pending.get(id) === job) this.pending.delete(id);
    });
    this.pending.set(id, job);
    return job;
  }
  async read(id) {
    const signal = this.controller.signal;
    const ensured = await this.ensure(id);
    signal.throwIfAborted();
    const body = await fs.readFile(ensured.file);
    signal.throwIfAborted();
    return new Uint8Array(body);
  }
  getVerifiedFile(id) {
    if (!Number.isSafeInteger(id) || !this.inputs.has(id)) return null;
    const input = this.inputs.get(id);
    if (!this.verified.has(input.sha256)) return null;
    return {
      file: path.join(this.directory, input.sha256),
      bytes: input.bytes,
      sha256: input.sha256,
      filename: input.filename,
    };
  }
  getVerifiedDynamicFile(key) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
    const meta = this.dynamicVerified.get(key);
    if (!meta) return null;
    return {
      file: path.join(this.dynamicDirectory, key),
      bytes: meta.size,
      sha256: meta.sha256,
      crc: String(meta.crc),
      filename: meta.filename,
    };
  }
  async fetchAllowlisted(urlString, options = {}) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    validateAllowlistedUrl(urlString);
    const maxBytes =
      options.maxBytes !== undefined
        ? Number(options.maxBytes)
        : DEFAULT_FETCH_MAX_BYTES;
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes <= 0 ||
      maxBytes > DEFAULT_ASSET_MAX_BYTES
    )
      throw Error('Invalid maxBytes limit for allowlisted fetch.');

    const response = await fetchAllowlistedResponse(urlString, signal, 60000);
    if (!response.ok)
      throw Error(`Upstream source returned HTTP ${response.status}`);
    if (!response.body) throw Error('Upstream source returned an empty body');
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes)
      throw Error('Upstream response exceeds maximum allowed size.');

    const chunks = [];
    let received = 0;
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      received += chunk.byteLength;
      if (received > maxBytes)
        throw Error('Upstream response exceeds maximum allowed size.');
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      bytes,
      contentType:
        response.headers.get('content-type') || 'application/octet-stream',
      status: response.status,
    };
  }
  ensureCatalogAsset(spec) {
    if (!spec || typeof spec !== 'object')
      return Promise.reject(Error('Invalid catalog asset specification.'));
    let parsed;
    try {
      parsed = validateAllowlistedUrl(spec.url);
    } catch (error) {
      return Promise.reject(error);
    }
    const expectedBytes = spec.bytes;
    const maxBytes = spec.maxBytes ?? DEFAULT_ASSET_MAX_BYTES;
    if (
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes <= 0 ||
      !Number.isSafeInteger(maxBytes) ||
      expectedBytes > maxBytes ||
      maxBytes > DEFAULT_ASSET_MAX_BYTES
    )
      return Promise.reject(Error('Invalid catalog asset byte size.'));
    let expectedCrc = null;
    try {
      expectedCrc = parseExpectedCrc(spec.crc);
    } catch (error) {
      return Promise.reject(error);
    }
    let expectedSha256 =
      typeof spec.sha256 === 'string' && spec.sha256
        ? spec.sha256.toLowerCase()
        : null;
    if (parsed.href === baCnSnapshot.url) {
      if (
        expectedBytes !== baCnSnapshot.bytes ||
        String(expectedCrc) !== baCnSnapshot.crc ||
        (expectedSha256 && expectedSha256 !== baCnSnapshot.sha256)
      )
        return Promise.reject(Error('Invalid Blue Archive CN snapshot.'));
      expectedSha256 = baCnSnapshot.sha256;
    }
    if (expectedSha256 && !/^[a-f0-9]{64}$/.test(expectedSha256))
      return Promise.reject(Error('Invalid catalog SHA-256 checksum.'));
    // GFL1's publisher lists only SHA-1 for its bundles and audio banks.
    // Keep this exception restricted to its CDNs, including on redirects.
    if (
      spec.sha1 !== undefined &&
      (!GFL1_CDN_HOSTS.has(parsed.hostname) ||
        typeof spec.sha1 !== 'string' ||
        !/^[a-f0-9]{40}$/i.test(spec.sha1))
    )
      return Promise.reject(
        Error('Invalid GFL1 catalog SHA-1 checksum or host.'),
      );
    const expectedSha1 = spec.sha1?.toLowerCase();
    // Nexon only publishes MD5 for Global originals. Restrict this
    // compatibility path to its official CDN, including redirects.
    if (
      spec.md5 !== undefined &&
      (!BA_GL_HOSTS.has(parsed.hostname) ||
        typeof spec.md5 !== 'string' ||
        !/^[0-9a-f]{32}$/i.test(spec.md5))
    )
      return Promise.reject(
        Error('Invalid BA Global catalog MD5 checksum or host.'),
      );
    const expectedMd5 = spec.md5?.toLowerCase();
    if (
      expectedCrc === null &&
      !expectedSha256 &&
      !expectedSha1 &&
      !expectedMd5
    )
      return Promise.reject(
        Error('Catalog asset requires CRC32 or SHA-256 verification.'),
      );

    // Preserve existing CRC and SHA-256 cache keys. Never share a pending
    // job or a verified file across different GFL1 manifest constraints.
    const cacheKey =
      expectedSha1 || expectedMd5
        ? createHash('sha256')
            .update(
              JSON.stringify([
                expectedMd5 ? 'ba-gl' : 'gfl1',
                parsed.href,
                expectedBytes,
                expectedSha1 ?? expectedMd5,
                expectedSha256,
                expectedCrc,
              ]),
            )
            .digest('hex')
        : (expectedSha256 ??
          createHash('sha256')
            .update(`${parsed.href}|${expectedBytes}|${expectedCrc}`)
            .digest('hex'));

    // A derived disk key can also be presented as a requested SHA-256.
    // Share work only if the checks to be performed are identical.
    const jobKey = [
      cacheKey,
      expectedBytes,
      expectedCrc,
      expectedSha256,
      expectedSha1,
      expectedMd5,
    ].join(':');
    if (this.dynamicPending.has(jobKey)) return this.dynamicPending.get(jobKey);
    const signal = this.controller.signal;
    const normalizedSpec = {
      key: cacheKey,
      url: parsed.href,
      bytes: expectedBytes,
      crc: expectedCrc,
      sha256: expectedSha256,
      sha1: expectedSha1,
      md5: expectedMd5,
      filename:
        typeof spec.filename === 'string' && spec.filename
          ? path.basename(spec.filename)
          : path.basename(parsed.pathname) || 'asset.bin',
    };
    const job = this.loadDynamicAsset(normalizedSpec, signal).finally(() => {
      if (this.dynamicPending.get(jobKey) === job)
        this.dynamicPending.delete(jobKey);
    });
    this.dynamicPending.set(jobKey, job);
    return job;
  }
  async readCatalogAsset(spec) {
    const signal = this.controller.signal;
    const ensured = await this.ensureCatalogAsset(spec);
    signal.throwIfAborted();
    const body = await fs.readFile(ensured.file);
    signal.throwIfAborted();
    return new Uint8Array(body);
  }
  async loadDynamicAsset(spec, signal) {
    signal.throwIfAborted();
    await fs.mkdir(this.dynamicDirectory, { recursive: true });
    const file = path.join(this.dynamicDirectory, spec.key);
    try {
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size === spec.bytes) {
        const cached = this.dynamicVerified.get(spec.key);
        if (
          cached &&
          cached.size === stat.size &&
          cached.mtimeMs === stat.mtimeMs &&
          matchesCatalogChecksums(spec, cached)
        ) {
          signal.throwIfAborted();
          return {
            key: spec.key,
            file,
            bytes: spec.bytes,
            sha256: cached.sha256,
            crc: String(cached.crc),
            filename: spec.filename,
            verified: true,
          };
        }
        const checked = await hashFile(file, signal, spec);
        if (
          checked.bytes === spec.bytes &&
          matchesCatalogChecksums(spec, checked)
        ) {
          this.dynamicVerified.set(spec.key, {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            sha256: checked.sha256,
            sha1: checked.sha1,
            md5: checked.md5,
            crc: checked.crc,
            filename: spec.filename,
          });
          signal.throwIfAborted();
          return {
            key: spec.key,
            file,
            bytes: spec.bytes,
            sha256: checked.sha256,
            crc: String(checked.crc),
            filename: spec.filename,
            verified: true,
          };
        }
      }
      this.dynamicVerified.delete(spec.key);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      this.dynamicVerified.delete(spec.key);
    }

    let last;
    let lastStatus = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const partial = file + '.' + randomUUID() + '.part';
      lastStatus = 0;
      try {
        const response = await fetchAllowlistedResponse(
          spec.url,
          signal,
          180000,
          spec.sha1
            ? GFL1_CDN_HOSTS
            : spec.md5
              ? BA_GL_HOSTS
              : ALLOWED_HOST_SET,
        );
        if (!response.ok) {
          lastStatus = response.status;
          throw Error(`Source returned HTTP ${response.status}`);
        }
        if (!response.body) throw Error('Source returned an empty body');
        const handle = await fs.open(partial, 'wx');
        const hash = createHash('sha256');
        const md5 = spec.md5 ? createHash('md5') : null;
        const sha1 = spec.sha1 ? createHash('sha1') : null;
        let crc = 0;
        let bytes = 0;
        try {
          for await (const chunk of response.body) {
            signal.throwIfAborted();
            bytes += chunk.byteLength;
            if (bytes > spec.bytes) throw Error('Catalog checksum mismatch');
            hash.update(chunk);
            sha1?.update(chunk);
            md5?.update(chunk);
            crc = crc32(chunk, crc);
            await writeAll(handle, chunk);
          }
        } finally {
          await handle.close();
        }
        signal.throwIfAborted();
        const sha256 = hash.digest('hex');
        const checksums = {
          sha256,
          sha1: sha1?.digest('hex'),
          md5: md5?.digest('hex'),
          crc,
        };
        if (bytes !== spec.bytes || !matchesCatalogChecksums(spec, checksums))
          throw Error('Catalog checksum mismatch');
        signal.throwIfAborted();
        await fs.rename(partial, file);
        const stat = await fs.stat(file);
        this.dynamicVerified.set(spec.key, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          ...checksums,
          filename: spec.filename,
        });
        return {
          key: spec.key,
          file,
          bytes: spec.bytes,
          sha256,
          crc: String(crc),
          filename: spec.filename,
          verified: true,
        };
      } catch (error) {
        last = error;
        await fs.rm(partial, { force: true });
        signal.throwIfAborted();
        if (lastStatus === 403 || lastStatus === 404) break;
      }
    }
    throw Error(
      await this.formatDownloadError(
        spec.filename,
        spec.url,
        lastStatus,
        last,
        signal,
      ),
    );
  }
  async loadFile(input, signal) {
    signal.throwIfAborted();
    if (
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !input.url.startsWith('https://') ||
      !Number.isSafeInteger(input.bytes) ||
      input.bytes <= 0
    )
      throw Error('Invalid pinned source.');
    await fs.mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, input.sha256);
    try {
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size === input.bytes) {
        const cached = this.verified.get(input.sha256);
        if (
          cached &&
          cached.size === stat.size &&
          cached.mtimeMs === stat.mtimeMs
        ) {
          signal.throwIfAborted();
          return {
            file,
            bytes: input.bytes,
            sha256: input.sha256,
            filename: input.filename,
            verified: true,
          };
        }
        const checked = await hashFile(file, signal);
        if (checked.bytes === input.bytes && checked.sha256 === input.sha256) {
          this.verified.set(input.sha256, {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
          signal.throwIfAborted();
          return {
            file,
            bytes: input.bytes,
            sha256: input.sha256,
            filename: input.filename,
            verified: true,
          };
        }
      }
      this.verified.delete(input.sha256);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      this.verified.delete(input.sha256);
    }
    let last;
    let lastStatus = 0;
    let resume;
    for (let attempt = 0; attempt < 2; attempt++) {
      const partial = resume?.partial ?? file + '.' + randomUUID() + '.part';
      let handle = resume?.handle;
      lastStatus = 0;
      try {
        signal.throwIfAborted();
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
        const response = await fetch(input.url, {
          signal: deadline,
          redirect: resume ? 'error' : 'follow',
          // Fetch sets Accept-Encoding to identity for Range requests.
          headers: resume
            ? { Range: `bytes=${resume.bytes}-`, 'If-Range': resume.etag }
            : { 'Accept-Encoding': 'identity' },
        });
        if (response.status !== 200 && response.status !== 206) {
          lastStatus = response.status;
          await response.body?.cancel();
          throw Error(`Source returned HTTP ${response.status}`);
        }
        if (!response.body) throw Error('Source returned an empty body');
        if (!validPinnedResponse(response, resume, input.bytes)) {
          await response.body.cancel();
          throw Error('Invalid original source range');
        }
        if (resume && response.status === 200) {
          // If-Range missed or Range was ignored. A 200 starts a new file
          // and hash at byte zero, still using only the second request.
          await handle.close();
          await fs.rm(partial);
          handle = undefined;
          resume = undefined;
        }
        // Large shared Unity packs go straight to disk. Bound untrusted source
        // responses by the pinned length and publish only after hashing them.
        handle ??= await fs.open(partial, 'wx');
        const hash = resume?.hash ?? createHash('sha256');
        let bytes = resume?.bytes ?? 0;
        try {
          for await (const chunk of response.body) {
            deadline.throwIfAborted();
            bytes += chunk.byteLength;
            if (bytes > input.bytes) throw Error('Original checksum mismatch');
            hash.update(chunk);
            await writeAll(handle, chunk);
          }
        } catch (error) {
          // Keep the open writer and digest only for a transport interruption.
          // A failed disk write, timeout or verification never reuses a prefix.
          if (
            attempt === 0 &&
            !deadline.aborted &&
            bytes > 0 &&
            bytes < input.bytes &&
            ['UND_ERR_SOCKET', 'ECONNRESET'].includes(error.cause?.code)
          ) {
            const etag = pinnedResumeTag(response, input.bytes);
            if (etag) {
              resume = { partial, handle, hash, bytes, etag };
              continue;
            }
          }
          throw error;
        }
        await handle.close();
        handle = undefined;
        deadline.throwIfAborted();
        if (bytes !== input.bytes || hash.digest('hex') !== input.sha256)
          throw Error('Original checksum mismatch');
        signal.throwIfAborted();
        await fs.rename(partial, file);
        const stat = await fs.stat(file);
        this.verified.set(input.sha256, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
        return {
          file,
          bytes: input.bytes,
          sha256: input.sha256,
          filename: input.filename,
          verified: true,
        };
      } catch (error) {
        last = error;
        try {
          await handle?.close();
        } finally {
          await fs.rm(partial, { force: true });
        }
        signal.throwIfAborted();
        if (lastStatus === 403 || lastStatus === 404) break;
      }
    }
    throw Error(
      await this.formatDownloadError(
        input.filename,
        input.url,
        lastStatus,
        last,
        signal,
      ),
    );
  }
}

module.exports = {
  SourceDownloader,
  ALLOWED_UPSTREAM_HOSTS,
  validateAllowlistedUrl,
  computeCrc32,
  activeBaJpMaintenance,
};
