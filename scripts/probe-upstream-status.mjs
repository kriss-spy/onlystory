import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { jpInfo, jpSnapshot } from '../src/downloads/ba/catalog-metadata.mjs';
import { renderStatusPageHtml } from './status-page-html.mjs';

export const BA_JP_NOTICE_URL =
  'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json';
export const BA_JP_POKEGUY_BASE =
  'https://ba.pokeguy.dev/com.YostarJP.BlueArchive/';
export const BA_JP_ZMKIMU_URL = 'https://ba.zmkimu.com/jp';
export const BA_GL_SERVER_INFO_URL =
  'https://nxm-eu-bagl.nexon.com/patch/server_info.json';
export const BA_GL_ZMKIMU_URL = 'https://ba.zmkimu.com/gl';
export const PJSK_STORAGE_PROBE_URL =
  'https://storage.sekai.best/sekai-live2d-assets/live2d/model_list.json';
export const PJSK_MASTER_PROBE_URL =
  'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/events.json';
export const GFL1_DATA_US_VERSION_URL =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-us/main/version.json';
export const GFL1_RESDATA_US_URL =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-us/main/resdata_no_hash.json';
export const GFL1_RESDATA_CN_URL =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-ch/main/resdata_no_hash.json';
export const GFL1_US_CDN_FALLBACK_URL =
  'https://gfus-cdn.sunborngame.com/android/5sJNizZuj7UAUoQkjr65k5FcCHlnKpD7yLcTQ78snjMtHI9Vds4DBe92sBb4GJassetanimation.ab';
export const GFL1_CN_CDN_FALLBACK_URL =
  'https://gf-cn.cdn.sunborngame.com/pc3080/vPbU9kmIl7jtYt6lx5mMD3hPR6Aofen836H89j29csWZJ8QRjbziDpjqOsctGkassetanimation.ab';

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEGRADED_LATENCY_MS = 5_000;
export const DEFAULT_HISTORY_LIMIT = 96;
export const DEFAULT_MAX_BYTES = 256 * 1024;
export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const PROBE_LOCATION = Object.freeze({
  provider: 'GitHub Actions',
  region: 'US',
  note: 'Checks run from GitHub Actions (US). If a service shows Operational here while downloads or catalog sync fail on your device, the issue is likely your local network, ISP, DNS, proxy, or regional routing rather than an upstream outage.',
});

const VALID_STATUSES = new Set([
  'operational',
  'maintenance',
  'degraded',
  'down',
]);

const ALLOWED_GFL1_CDN_HOSTS = new Set([
  'gfus-cdn.sunborngame.com',
  'gf-cn.cdn.sunborngame.com',
]);

export function parseJstTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(
    trimmed,
  );
  if (naive) {
    return Date.parse(`${naive[1]}T${naive[2]}+09:00`);
  }
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      trimmed,
    )
  ) {
    return Date.parse(trimmed);
  }
  return NaN;
}

export function formatJstTimestamp(ms) {
  if (!Number.isFinite(ms)) return null;
  const jst = new Date(ms + 9 * 60 * 60 * 1000);
  return `${jst.toISOString().slice(0, 16).replace('T', ' ')} JST`;
}

export function parseBaJpMaintenance(notice, nowMs = Date.now()) {
  const latestClientVersion =
    typeof notice?.LatestAndroidClientVersion === 'string'
      ? notice.LatestAndroidClientVersion
      : typeof notice?.LatestClientVersion === 'string'
        ? notice.LatestClientVersion
        : null;
  const serverStatus =
    typeof notice?.ServerStatus === 'number' ? notice.ServerStatus : null;
  const maintenance = notice?.Maintenance;

  if (!maintenance || typeof maintenance !== 'object') {
    return {
      state: 'none',
      startJst: null,
      endJst: null,
      startIso: null,
      endIso: null,
      text: null,
      latestClientVersion,
      serverStatus,
    };
  }

  const startMs = parseJstTimestamp(maintenance.StartDate);
  const endMs = parseJstTimestamp(maintenance.EndDate);
  const text =
    typeof maintenance.Text === 'string' && maintenance.Text.trim()
      ? maintenance.Text.trim()
      : null;

  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return {
      state: 'none',
      startJst: null,
      endJst: null,
      startIso: null,
      endIso: null,
      text,
      latestClientVersion,
      serverStatus,
    };
  }

  let state = 'past';
  if (nowMs < startMs) state = 'upcoming';
  else if (nowMs >= startMs && nowMs < endMs) state = 'active';

  return {
    state,
    startJst: formatJstTimestamp(startMs),
    endJst: formatJstTimestamp(endMs),
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    text,
    latestClientVersion,
    serverStatus,
  };
}

export function extractBundledJpRelease(infoUrl = jpInfo) {
  const match = /\/r\d+_(\d+)_[\w-]+\.json$/i.exec(String(infoUrl ?? ''));
  return match ? `1.${match[1]}` : null;
}

export function extractJpReleaseFromVersion(clientVersion) {
  if (typeof clientVersion !== 'string') return null;
  const match = /^(\d+\.\d+)\.\d+$/.exec(clientVersion.trim());
  return match ? match[1] : null;
}

export function extractJpPatchRoot(serverInfo, release) {
  if (!Array.isArray(serverInfo?.ConnectionGroups)) {
    return { isLivePublished: false, patchRoot: null };
  }
  const group = serverInfo.ConnectionGroups.find(
    (entry) => entry?.Name === 'Prod-Audit',
  );
  const isLivePublished = group?.IsLivePublished === true;
  if (!Array.isArray(group?.OverrideConnectionGroups)) {
    return { isLivePublished, patchRoot: null };
  }

  const isValidRoot = (value) =>
    typeof value === 'string' &&
    /^https:\/\/prod-clientpatch\.bluearchiveyostar\.com\/[\w-]+\/?$/.test(
      value,
    );

  let match = null;
  if (release) {
    for (let i = group.OverrideConnectionGroups.length - 1; i >= 0; i -= 1) {
      const candidate = group.OverrideConnectionGroups[i];
      if (
        candidate?.Name === release &&
        isValidRoot(candidate?.AddressablesCatalogUrlRoot)
      ) {
        match = candidate.AddressablesCatalogUrlRoot.replace(/\/$/, '');
        break;
      }
    }
  }
  if (!match) {
    for (let i = group.OverrideConnectionGroups.length - 1; i >= 0; i -= 1) {
      const candidate = group.OverrideConnectionGroups[i];
      if (isValidRoot(candidate?.AddressablesCatalogUrlRoot)) {
        match = candidate.AddressablesCatalogUrlRoot.replace(/\/$/, '');
        break;
      }
    }
  }

  return { isLivePublished, patchRoot: match };
}

export function parseGfl1ResdataAssetUrl(snippet, fallbackUrl) {
  if (typeof snippet !== 'string' || !snippet) return fallbackUrl;
  const httpsMatch = /"resHttpsUrl"\s*:\s*"([^"]+)"/.exec(snippet);
  const httpMatch = /"resUrl"\s*:\s*"([^"]+)"/.exec(snippet);
  const resnameMatch = /"resname"\s*:\s*"([A-Za-z0-9_.-]+)"/.exec(snippet);
  const rawBase = httpsMatch?.[1] || httpMatch?.[1];
  const resname = resnameMatch?.[1];
  if (!rawBase || !resname) return fallbackUrl;

  try {
    const normalized = rawBase.replace(/^http:\/\//i, 'https://');
    const parsed = new URL(normalized);
    if (
      parsed.protocol !== 'https:' ||
      !ALLOWED_GFL1_CDN_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return fallbackUrl;
    }
    const base = parsed.toString().replace(/\/?$/, '/');
    return `${base}${resname}.ab`;
  } catch {
    return fallbackUrl;
  }
}

function formatFetchError(error) {
  if (!error) return 'Request failed';
  const causeCode = error?.cause?.code;
  const name = error?.name;
  if (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    causeCode === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return 'Request timed out';
  }
  if (causeCode) {
    return `${causeCode}: ${error.cause?.message || error.message || 'Network error'}`;
  }
  return error.message || String(error);
}

async function readBoundedBytes(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.byteLength > maxBytes ? buffer.subarray(0, maxBytes) : buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released
    }
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function boundedFetch(
  url,
  {
    method = 'GET',
    headers = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
    fetchImpl = globalThis.fetch,
    nowPerf = () => performance.now(),
  } = {},
) {
  const start = nowPerf();
  const signal =
    typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  try {
    const response = await fetchImpl(url, {
      method,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        ...headers,
      },
      redirect: 'follow',
      signal,
    });

    let bytes = null;
    if (method === 'HEAD') {
      await response.body?.cancel?.().catch(() => {});
    } else {
      bytes = await readBoundedBytes(response, maxBytes);
    }

    const latencyMs = Math.max(0, Math.round(nowPerf() - start));
    return {
      ok: true,
      url: response.url || url,
      httpStatus: response.status,
      headers: response.headers,
      bytes,
      text: bytes ? new TextDecoder().decode(bytes) : '',
      latencyMs,
      error: null,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Math.round(nowPerf() - start));
    return {
      ok: false,
      url,
      httpStatus: null,
      headers: null,
      bytes: null,
      text: '',
      latencyMs,
      error: formatFetchError(error),
    };
  }
}

async function probeHeadOrRange(url, options) {
  const head = await boundedFetch(url, { ...options, method: 'HEAD' });
  if (head.ok && head.httpStatus === 405) {
    const ranged = await boundedFetch(url, {
      ...options,
      method: 'GET',
      headers: { ...options.headers, Range: 'bytes=0-63' },
      maxBytes: 64,
    });
    return { ...ranged, methodUsed: 'GET' };
  }
  return { ...head, methodUsed: 'HEAD' };
}

function classifyHttpStatus(
  result,
  {
    degradedLatencyMs = DEGRADED_LATENCY_MS,
    maintenanceActive = false,
    maintenanceHttpCodes = [403, 404, 503],
  } = {},
) {
  if (!result.ok || result.httpStatus === null) {
    return 'down';
  }
  if (maintenanceActive && maintenanceHttpCodes.includes(result.httpStatus)) {
    return 'maintenance';
  }
  if (result.httpStatus === 429) {
    return 'degraded';
  }
  if (result.httpStatus >= 200 && result.httpStatus < 300) {
    return result.latencyMs >= degradedLatencyMs ? 'degraded' : 'operational';
  }
  return 'down';
}

function isHex64(text) {
  return /^[0-9a-f]{64}$/i.test(String(text ?? '').trim());
}

async function probeBaJpGroup(options) {
  const { nowMs, checkedAt, degradedLatencyMs } = options;
  const noticeRes = await boundedFetch(BA_JP_NOTICE_URL, {
    ...options,
    method: 'GET',
    maxBytes: DEFAULT_MAX_BYTES,
  });

  let noticeJson = null;
  let noticeParseError = null;
  if (
    noticeRes.ok &&
    noticeRes.httpStatus >= 200 &&
    noticeRes.httpStatus < 300
  ) {
    try {
      noticeJson = JSON.parse(noticeRes.text);
    } catch {
      noticeParseError = 'Invalid JSON payload';
    }
  }

  const maintenance = parseBaJpMaintenance(noticeJson, nowMs);
  const maintenanceActive = maintenance.state === 'active';
  const release = extractJpReleaseFromVersion(maintenance.latestClientVersion);
  const bundledRelease = extractBundledJpRelease(jpInfo);

  let noticeStatus = classifyHttpStatus(noticeRes, { degradedLatencyMs });
  let noticeDetail = '';
  if (noticeParseError) {
    noticeStatus = 'degraded';
    noticeDetail = noticeParseError;
  } else if (noticeStatus === 'operational' || noticeStatus === 'degraded') {
    if (maintenanceActive) {
      noticeStatus = 'maintenance';
      noticeDetail = `Maintenance active (${maintenance.startJst} – ${maintenance.endJst})${maintenance.text ? ` · ${maintenance.text}` : ''}`;
    } else if (maintenance.state === 'upcoming') {
      noticeDetail = `Upcoming maintenance ${maintenance.startJst} – ${maintenance.endJst}${maintenance.latestClientVersion ? ` · Client ${maintenance.latestClientVersion}` : ''}`;
    } else {
      noticeDetail = maintenance.latestClientVersion
        ? `Client ${maintenance.latestClientVersion} · No active maintenance`
        : 'No active maintenance';
    }
  } else {
    noticeDetail = noticeRes.error || `HTTP ${noticeRes.httpStatus}`;
  }

  const noticeService = {
    id: 'ba-jp-notice',
    name: 'Yostar Notice Index',
    url: BA_JP_NOTICE_URL,
    method: 'GET',
    status: noticeStatus,
    httpStatus: noticeRes.httpStatus,
    latencyMs: noticeRes.latencyMs,
    checkedAt,
    detail: noticeDetail,
    error: noticeRes.error,
    meta: {
      latestClientVersion: maintenance.latestClientVersion,
      maintenanceState: maintenance.state,
      serverStatus: maintenance.serverStatus,
    },
  };

  // Resolve current JP server-info endpoint (bundled jpInfo + ba.pokeguy.dev rotation pointer)
  let serverInfoUrl = jpInfo;
  let rotationNote = `bundled ${bundledRelease ?? 'endpoint'}`;
  let rotationFallback = false;
  let pokeguyBuild = null;

  if (release && release !== bundledRelease) {
    const versionRes = await boundedFetch(`${BA_JP_POKEGUY_BASE}version.txt`, {
      ...options,
      method: 'GET',
      maxBytes: 1024,
    });
    const build = versionRes.ok ? versionRes.text.trim() : '';
    if (
      versionRes.ok &&
      versionRes.httpStatus === 200 &&
      /^\d+\.\d+\.\d+$/.test(build) &&
      build.startsWith(`${release}.`)
    ) {
      pokeguyBuild = build;
      const cfgRes = await boundedFetch(
        `${BA_JP_POKEGUY_BASE}${build}/GameMainConfig.json`,
        {
          ...options,
          method: 'GET',
          maxBytes: 64 * 1024,
        },
      );
      let rotatedUrl = null;
      if (cfgRes.ok && cfgRes.httpStatus === 200) {
        try {
          const cfg = JSON.parse(cfgRes.text);
          if (
            typeof cfg?.ServerInfoDataUrl === 'string' &&
            /^https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json$/.test(
              cfg.ServerInfoDataUrl,
            )
          ) {
            rotatedUrl = cfg.ServerInfoDataUrl;
          }
        } catch {
          // Handled by fallback below
        }
      }
      if (rotatedUrl) {
        serverInfoUrl = rotatedUrl;
        rotationNote = `rotated via pokeguy (${build})`;
      } else {
        rotationFallback = true;
        rotationNote = `pokeguy config unavailable for ${build}; fell back to bundled endpoint`;
      }
    } else {
      rotationFallback = true;
      rotationNote = `pokeguy pointer did not match ${release}; fell back to bundled endpoint`;
    }
  }

  const serverInfoRes = await boundedFetch(serverInfoUrl, {
    ...options,
    method: 'GET',
    maxBytes: DEFAULT_MAX_BYTES,
  });

  let serverInfoJson = null;
  let serverInfoParseError = null;
  if (
    serverInfoRes.ok &&
    serverInfoRes.httpStatus >= 200 &&
    serverInfoRes.httpStatus < 300
  ) {
    try {
      serverInfoJson = JSON.parse(serverInfoRes.text);
    } catch {
      serverInfoParseError = 'Invalid JSON payload';
    }
  }

  const { isLivePublished, patchRoot } = extractJpPatchRoot(
    serverInfoJson,
    release,
  );

  let serverInfoStatus = classifyHttpStatus(serverInfoRes, {
    degradedLatencyMs,
    maintenanceActive,
  });
  let serverInfoDetail = '';
  if (serverInfoParseError) {
    serverInfoStatus = 'degraded';
    serverInfoDetail = serverInfoParseError;
  } else if (
    serverInfoStatus === 'operational' ||
    serverInfoStatus === 'degraded'
  ) {
    if (!isLivePublished) {
      serverInfoStatus = maintenanceActive ? 'maintenance' : 'degraded';
      serverInfoDetail = maintenanceActive
        ? `Prod-Audit offline for maintenance (${rotationNote})`
        : `Prod-Audit IsLivePublished=false (${rotationNote})`;
    } else if (!patchRoot) {
      serverInfoStatus = 'degraded';
      serverInfoDetail = `Missing patch root in ConnectionGroups (${rotationNote})`;
    } else if (rotationFallback) {
      serverInfoStatus = 'degraded';
      serverInfoDetail = rotationNote;
    } else {
      serverInfoDetail = `Prod-Audit live · ${rotationNote}`;
    }
  } else if (serverInfoStatus === 'maintenance') {
    serverInfoDetail = `Restricted during maintenance (HTTP ${serverInfoRes.httpStatus}) · ${rotationNote}`;
  } else {
    serverInfoDetail =
      serverInfoRes.error || `HTTP ${serverInfoRes.httpStatus}`;
  }

  const serverInfoService = {
    id: 'ba-jp-server-info',
    name: 'Yostar Server Info',
    url: serverInfoUrl,
    method: 'GET',
    status: serverInfoStatus,
    httpStatus: serverInfoRes.httpStatus,
    latencyMs: serverInfoRes.latencyMs,
    checkedAt,
    detail: serverInfoDetail,
    error: serverInfoRes.error,
    meta: {
      pokeguyBuild,
      isLivePublished,
      patchRoot,
    },
  };

  // Probe TableCatalog.bytes on resolved patch root (or bundled snapshot fallback)
  const usedSnapshotRoot = !patchRoot;
  const activePatchRoot = (patchRoot || jpSnapshot.resourceBaseUrl).replace(
    /\/$/,
    '',
  );
  const tableCatalogUrl = `${activePatchRoot}/TableBundles/TableCatalog.bytes`;

  const [tableRes, zmkimuRes] = await Promise.all([
    probeHeadOrRange(tableCatalogUrl, options),
    boundedFetch(BA_JP_ZMKIMU_URL, {
      ...options,
      method: 'GET',
      maxBytes: 1024,
    }),
  ]);

  let tableStatus = classifyHttpStatus(tableRes, {
    degradedLatencyMs,
    maintenanceActive,
  });
  let tableDetail = '';
  const contentLength = tableRes.headers?.get?.('content-length');
  if (tableStatus === 'operational' || tableStatus === 'degraded') {
    if (usedSnapshotRoot) {
      tableStatus = 'degraded';
      tableDetail = `Bundled snapshot root (${jpSnapshot.version}) reachable; live patch root unavailable`;
    } else {
      tableDetail = contentLength
        ? `Resolved patch root · ${Number(contentLength).toLocaleString('en-US')} bytes`
        : 'Resolved patch root reachable';
      if (maintenanceActive) {
        tableDetail += ' (maintenance active)';
      }
    }
  } else if (tableStatus === 'maintenance') {
    tableDetail = `Restricted during maintenance (HTTP ${tableRes.httpStatus})`;
  } else {
    tableDetail = tableRes.error || `HTTP ${tableRes.httpStatus}`;
  }

  const tableService = {
    id: 'ba-jp-table-catalog',
    name: 'Yostar Patch CDN (TableCatalog.bytes)',
    url: tableCatalogUrl,
    method: tableRes.methodUsed,
    status: tableStatus,
    httpStatus: tableRes.httpStatus,
    latencyMs: tableRes.latencyMs,
    checkedAt,
    detail: tableDetail,
    error: tableRes.error,
    meta: {
      usedSnapshotRoot,
      patchRoot: activePatchRoot,
    },
  };

  let zmkimuStatus = classifyHttpStatus(zmkimuRes, { degradedLatencyMs });
  let zmkimuDetail = '';
  if (zmkimuStatus === 'operational' || zmkimuStatus === 'degraded') {
    if (isHex64(zmkimuRes.text)) {
      zmkimuDetail = 'Valid 64-hex database key returned';
    } else {
      zmkimuStatus = 'degraded';
      zmkimuDetail = 'Unexpected key response format';
    }
  } else {
    zmkimuDetail = zmkimuRes.error || `HTTP ${zmkimuRes.httpStatus}`;
  }

  const zmkimuService = {
    id: 'ba-jp-zmkimu',
    name: 'JP Database Key Mirror (zmkimu)',
    url: BA_JP_ZMKIMU_URL,
    method: 'GET',
    status: zmkimuStatus,
    httpStatus: zmkimuRes.httpStatus,
    latencyMs: zmkimuRes.latencyMs,
    checkedAt,
    detail: zmkimuDetail,
    error: zmkimuRes.error,
  };

  const services = [
    noticeService,
    serverInfoService,
    tableService,
    zmkimuService,
  ];
  return {
    group: {
      id: 'ba-jp',
      name: 'Blue Archive (JP)',
      ...summarizeGroupStatus(services),
      services,
    },
    maintenance,
  };
}

async function probeBaGlGroup(options) {
  const { checkedAt, degradedLatencyMs } = options;
  const [infoRes, zmkimuRes] = await Promise.all([
    boundedFetch(BA_GL_SERVER_INFO_URL, {
      ...options,
      method: 'GET',
      maxBytes: DEFAULT_MAX_BYTES,
    }),
    boundedFetch(BA_GL_ZMKIMU_URL, {
      ...options,
      method: 'GET',
      maxBytes: 1024,
    }),
  ]);

  let infoStatus = classifyHttpStatus(infoRes, { degradedLatencyMs });
  let infoDetail = '';
  if (infoStatus === 'operational' || infoStatus === 'degraded') {
    try {
      const parsed = JSON.parse(infoRes.text);
      if (parsed && typeof parsed === 'object') {
        const version =
          parsed.latest_build_version ||
          parsed.version ||
          parsed.api_version ||
          null;
        infoDetail = version
          ? `Valid JSON metadata (${version})`
          : 'Valid JSON metadata returned';
      } else {
        infoStatus = 'degraded';
        infoDetail = 'Unexpected JSON structure';
      }
    } catch {
      infoStatus = 'degraded';
      infoDetail = 'Invalid JSON payload';
    }
  } else {
    const reason = infoRes.error || `HTTP ${infoRes.httpStatus}`;
    infoDetail = `${reason} (Onlystory can fall back to bundled Global snapshot)`;
  }

  let zmkimuStatus = classifyHttpStatus(zmkimuRes, { degradedLatencyMs });
  let zmkimuDetail = '';
  if (zmkimuStatus === 'operational' || zmkimuStatus === 'degraded') {
    if (isHex64(zmkimuRes.text)) {
      zmkimuDetail = 'Valid 64-hex database key returned';
    } else {
      zmkimuStatus = 'degraded';
      zmkimuDetail = 'Unexpected key response format';
    }
  } else {
    zmkimuDetail = zmkimuRes.error || `HTTP ${zmkimuRes.httpStatus}`;
  }

  const services = [
    {
      id: 'ba-gl-server-info',
      name: 'Nexon Global Server Info',
      url: BA_GL_SERVER_INFO_URL,
      method: 'GET',
      status: infoStatus,
      httpStatus: infoRes.httpStatus,
      latencyMs: infoRes.latencyMs,
      checkedAt,
      detail: infoDetail,
      error: infoRes.error,
    },
    {
      id: 'ba-gl-zmkimu',
      name: 'Global Database Key Mirror (zmkimu)',
      url: BA_GL_ZMKIMU_URL,
      method: 'GET',
      status: zmkimuStatus,
      httpStatus: zmkimuRes.httpStatus,
      latencyMs: zmkimuRes.latencyMs,
      checkedAt,
      detail: zmkimuDetail,
      error: zmkimuRes.error,
    },
  ];

  return {
    id: 'ba-gl',
    name: 'Blue Archive (Global)',
    ...summarizeGroupStatus(services),
    services,
  };
}

async function probePjskGroup(options) {
  const { checkedAt, degradedLatencyMs } = options;
  const [storageRes, masterRes] = await Promise.all([
    probeHeadOrRange(PJSK_STORAGE_PROBE_URL, options),
    probeHeadOrRange(PJSK_MASTER_PROBE_URL, options),
  ]);

  const storageStatus = classifyHttpStatus(storageRes, { degradedLatencyMs });
  const masterStatus = classifyHttpStatus(masterRes, { degradedLatencyMs });

  const services = [
    {
      id: 'pjsk-storage',
      name: 'Sekai Asset CDN (storage.sekai.best)',
      url: PJSK_STORAGE_PROBE_URL,
      method: storageRes.methodUsed,
      status: storageStatus,
      httpStatus: storageRes.httpStatus,
      latencyMs: storageRes.latencyMs,
      checkedAt,
      detail:
        storageStatus === 'operational'
          ? 'Live2D & scenario asset storage reachable'
          : storageRes.error || `HTTP ${storageRes.httpStatus}`,
      error: storageRes.error,
    },
    {
      id: 'pjsk-master-db',
      name: 'Sekai Master DB (Sekai-World)',
      url: PJSK_MASTER_PROBE_URL,
      method: masterRes.methodUsed,
      status: masterStatus,
      httpStatus: masterRes.httpStatus,
      latencyMs: masterRes.latencyMs,
      checkedAt,
      detail:
        masterStatus === 'operational'
          ? 'GitHub raw catalog metadata reachable'
          : masterRes.error || `HTTP ${masterRes.httpStatus}`,
      error: masterRes.error,
    },
  ];

  return {
    id: 'pjsk',
    name: 'Project SEKAI',
    ...summarizeGroupStatus(services),
    services,
  };
}

async function probeGfl1Group(options) {
  const { checkedAt, degradedLatencyMs } = options;

  // Fetch tiny version.json + bounded 16 KB slices of resdata_no_hash.json to locate current CDN assets
  const [dataVerRes, usSnippetRes, cnSnippetRes] = await Promise.all([
    boundedFetch(GFL1_DATA_US_VERSION_URL, {
      ...options,
      method: 'GET',
      maxBytes: 16 * 1024,
    }),
    boundedFetch(GFL1_RESDATA_US_URL, {
      ...options,
      method: 'GET',
      headers: { Range: 'bytes=0-16383' },
      maxBytes: 16 * 1024,
    }),
    boundedFetch(GFL1_RESDATA_CN_URL, {
      ...options,
      method: 'GET',
      headers: { Range: 'bytes=0-16383' },
      maxBytes: 16 * 1024,
    }),
  ]);

  const usAssetUrl = parseGfl1ResdataAssetUrl(
    usSnippetRes.ok &&
      usSnippetRes.httpStatus >= 200 &&
      usSnippetRes.httpStatus < 300
      ? usSnippetRes.text
      : '',
    GFL1_US_CDN_FALLBACK_URL,
  );
  const cnAssetUrl = parseGfl1ResdataAssetUrl(
    cnSnippetRes.ok &&
      cnSnippetRes.httpStatus >= 200 &&
      cnSnippetRes.httpStatus < 300
      ? cnSnippetRes.text
      : '',
    GFL1_CN_CDN_FALLBACK_URL,
  );

  const [usCdnRes, cnCdnRes] = await Promise.all([
    probeHeadOrRange(usAssetUrl, options),
    probeHeadOrRange(cnAssetUrl, options),
  ]);

  let dataStatus = classifyHttpStatus(dataVerRes, { degradedLatencyMs });
  let dataDetail = '';
  if (dataStatus === 'operational' || dataStatus === 'degraded') {
    try {
      const parsed = JSON.parse(dataVerRes.text);
      if (parsed && (parsed.data_version || parsed.ab_version)) {
        dataDetail = `Data ${parsed.ab_version || parsed.data_version}`;
      } else {
        dataStatus = 'degraded';
        dataDetail = 'Missing version fields in version.json';
      }
    } catch {
      dataStatus = 'degraded';
      dataDetail = 'Invalid JSON payload';
    }
  } else {
    dataDetail = dataVerRes.error || `HTTP ${dataVerRes.httpStatus}`;
  }

  const usCdnStatus = classifyHttpStatus(usCdnRes, { degradedLatencyMs });
  const cnCdnStatus = classifyHttpStatus(cnCdnRes, { degradedLatencyMs });
  const cnAcao = cnCdnRes.headers?.get?.('access-control-allow-origin');

  const services = [
    {
      id: 'gfl1-us-cdn',
      name: 'GFL1 US Asset CDN (Sunborn)',
      url: usAssetUrl,
      method: usCdnRes.methodUsed,
      status: usCdnStatus,
      httpStatus: usCdnRes.httpStatus,
      latencyMs: usCdnRes.latencyMs,
      checkedAt,
      detail:
        usCdnStatus === 'operational'
          ? 'Desktop US bundle CDN reachable'
          : usCdnRes.error || `HTTP ${usCdnRes.httpStatus}`,
      error: usCdnRes.error,
    },
    {
      id: 'gfl1-cn-cdn',
      name: 'GFL1 CN Asset CDN (Sunborn / Browser CORS)',
      url: cnAssetUrl,
      method: cnCdnRes.methodUsed,
      status: cnCdnStatus,
      httpStatus: cnCdnRes.httpStatus,
      latencyMs: cnCdnRes.latencyMs,
      checkedAt,
      detail:
        cnCdnStatus === 'operational'
          ? cnAcao
            ? `Browser CDN reachable (CORS: ${cnAcao})`
            : 'Browser CDN reachable'
          : cnCdnRes.error || `HTTP ${cnCdnRes.httpStatus}`,
      error: cnCdnRes.error,
    },
    {
      id: 'gfl1-data-tools',
      name: 'GFL1 Story & Metadata (gf-data-tools)',
      url: GFL1_DATA_US_VERSION_URL,
      method: 'GET',
      status: dataStatus,
      httpStatus: dataVerRes.httpStatus,
      latencyMs: dataVerRes.latencyMs,
      checkedAt,
      detail: dataDetail,
      error: dataVerRes.error,
    },
  ];

  return {
    id: 'gfl1',
    name: "Girls' Frontline 1",
    ...summarizeGroupStatus(services),
    services,
  };
}

export function summarizeGroupStatus(services) {
  const counts = {
    operational: 0,
    maintenance: 0,
    degraded: 0,
    down: 0,
    total: services.length,
  };
  for (const service of services) {
    if (service.status in counts) counts[service.status] += 1;
  }

  if (counts.total === 0) {
    return { status: 'down', summary: 'No services checked' };
  }
  if (counts.operational === counts.total) {
    return { status: 'operational', summary: 'All services operational' };
  }
  if (counts.down === counts.total) {
    return { status: 'down', summary: 'All services unreachable' };
  }
  if (counts.down > 0) {
    return {
      status: 'degraded',
      summary: `${counts.down} of ${counts.total} service${counts.total === 1 ? '' : 's'} down`,
    };
  }
  if (counts.maintenance > 0 && counts.degraded === 0) {
    return {
      status: 'maintenance',
      summary: `${counts.maintenance} service${counts.maintenance === 1 ? '' : 's'} in maintenance`,
    };
  }
  return {
    status: 'degraded',
    summary: `${counts.degraded} service${counts.degraded === 1 ? '' : 's'} degraded`,
  };
}

export function summarizeOverallStatus(groups) {
  const allServices = groups.flatMap((g) => g.services ?? []);
  const counts = {
    operational: 0,
    maintenance: 0,
    degraded: 0,
    down: 0,
    total: allServices.length,
  };
  for (const service of allServices) {
    if (service.status in counts) counts[service.status] += 1;
  }

  if (counts.total === 0) {
    return { status: 'down', headline: 'No upstream services checked', counts };
  }
  if (counts.operational === counts.total) {
    return {
      status: 'operational',
      headline: 'All Upstream Services Operational',
      counts,
    };
  }
  if (counts.down === counts.total) {
    return {
      status: 'down',
      headline: 'Major Upstream Outage',
      counts,
    };
  }
  if (counts.down > 0) {
    return {
      status: 'degraded',
      headline: `${counts.down} Upstream Service${counts.down === 1 ? '' : 's'} Down`,
      counts,
    };
  }
  if (counts.maintenance > 0 && counts.degraded === 0) {
    return {
      status: 'maintenance',
      headline: 'Scheduled Upstream Maintenance In Progress',
      counts,
    };
  }
  return {
    status: 'degraded',
    headline: 'Some Upstream Services Degraded',
    counts,
  };
}

export function mergeStatusHistory(
  previousStatus,
  currentReport,
  limit = DEFAULT_HISTORY_LIMIT,
) {
  const safeLimit = Math.max(
    1,
    Number.isInteger(limit) ? limit : DEFAULT_HISTORY_LIMIT,
  );
  const byTimestamp = new Map();

  const previousEntries = Array.isArray(previousStatus?.history)
    ? previousStatus.history
    : [];
  for (const entry of previousEntries) {
    if (!entry || typeof entry.checkedAt !== 'string') continue;
    if (!Number.isFinite(Date.parse(entry.checkedAt))) continue;
    const services = {};
    if (entry.services && typeof entry.services === 'object') {
      for (const [id, sample] of Object.entries(entry.services)) {
        if (!sample || typeof sample !== 'object') continue;
        services[id] = {
          status: VALID_STATUSES.has(sample.status) ? sample.status : 'down',
          httpStatus:
            typeof sample.httpStatus === 'number' ? sample.httpStatus : null,
          latencyMs:
            typeof sample.latencyMs === 'number' &&
            Number.isFinite(sample.latencyMs)
              ? Math.round(sample.latencyMs)
              : null,
        };
      }
    }
    byTimestamp.set(entry.checkedAt, {
      checkedAt: entry.checkedAt,
      overallStatus: VALID_STATUSES.has(entry.overallStatus)
        ? entry.overallStatus
        : 'down',
      services,
    });
  }

  const currentServices = {};
  for (const group of currentReport.groups ?? []) {
    for (const service of group.services ?? []) {
      currentServices[service.id] = {
        status: VALID_STATUSES.has(service.status) ? service.status : 'down',
        httpStatus:
          typeof service.httpStatus === 'number' ? service.httpStatus : null,
        latencyMs:
          typeof service.latencyMs === 'number' &&
          Number.isFinite(service.latencyMs)
            ? Math.round(service.latencyMs)
            : null,
      };
    }
  }

  byTimestamp.set(currentReport.generatedAt, {
    checkedAt: currentReport.generatedAt,
    overallStatus: currentReport.overall?.status ?? 'down',
    services: currentServices,
  });

  const sorted = [...byTimestamp.values()].sort(
    (a, b) => Date.parse(a.checkedAt) - Date.parse(b.checkedAt),
  );
  return sorted.slice(-safeLimit);
}

export async function loadPreviousStatus(
  source,
  { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {},
) {
  if (!source || typeof source !== 'string') return null;
  try {
    if (/^https?:\/\//i.test(source)) {
      const res = await boundedFetch(source, {
        method: 'GET',
        timeoutMs,
        maxBytes: 2 * 1024 * 1024,
        fetchImpl,
      });
      if (!res.ok || res.httpStatus !== 200) return null;
      return JSON.parse(res.text);
    }
    const raw = await fs.readFile(source, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function probeUpstreamServices({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  degradedLatencyMs = DEGRADED_LATENCY_MS,
  nowMs = Date.now(),
  nowPerf = () => performance.now(),
  previousStatus = null,
  historyLimit = DEFAULT_HISTORY_LIMIT,
} = {}) {
  const checkedAt = new Date(nowMs).toISOString();
  const options = {
    fetchImpl,
    timeoutMs,
    degradedLatencyMs,
    nowMs,
    checkedAt,
    nowPerf,
  };

  const [baJpResult, baGlGroup, pjskGroup, gfl1Group] = await Promise.all([
    probeBaJpGroup(options),
    probeBaGlGroup(options),
    probePjskGroup(options),
    probeGfl1Group(options),
  ]);

  const groups = [baJpResult.group, baGlGroup, pjskGroup, gfl1Group];
  const overall = summarizeOverallStatus(groups);

  const report = {
    schemaVersion: 1,
    generatedAt: checkedAt,
    probeLocation: PROBE_LOCATION,
    overall,
    maintenance: {
      baJp: baJpResult.maintenance,
    },
    groups,
    history: [],
    historyLimit,
  };

  report.history = mergeStatusHistory(previousStatus, report, historyLimit);
  return report;
}

export async function generateStatusSite({
  outDir,
  previousStatusSource = null,
  previousStatus = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  degradedLatencyMs = DEGRADED_LATENCY_MS,
  historyLimit = DEFAULT_HISTORY_LIMIT,
  repo = 'kriss-spy/onlystory',
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
  nowPerf = () => performance.now(),
} = {}) {
  if (!outDir) {
    throw new Error('outDir is required to generate the status site.');
  }
  const prior =
    previousStatus ??
    (previousStatusSource
      ? await loadPreviousStatus(previousStatusSource, { timeoutMs, fetchImpl })
      : null);

  const report = await probeUpstreamServices({
    fetchImpl,
    timeoutMs,
    degradedLatencyMs,
    nowMs,
    nowPerf,
    previousStatus: prior,
    historyLimit,
  });

  const html = renderStatusPageHtml(report, { repo });
  await fs.mkdir(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'status.json');
  const htmlPath = path.join(outDir, 'index.html');
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8'),
    fs.writeFile(htmlPath, html, 'utf8'),
  ]);

  return { report, jsonPath, htmlPath };
}

export { renderStatusPageHtml };

function parseCliArgs(argv) {
  const args = {
    outDir: '_site',
    previousStatusSource: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    historyLimit: DEFAULT_HISTORY_LIMIT,
    repo: process.env.GITHUB_REPOSITORY || 'kriss-spy/onlystory',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === '--out-dir' || arg === '-o') && next) {
      args.outDir = next;
      i += 1;
    } else if (arg === '--previous-status' && next) {
      args.previousStatusSource = next;
      i += 1;
    } else if (arg === '--timeout-ms' && next) {
      const parsed = Number(next);
      if (Number.isFinite(parsed) && parsed > 0) args.timeoutMs = parsed;
      i += 1;
    } else if (arg === '--history-limit' && next) {
      const parsed = Number(next);
      if (Number.isInteger(parsed) && parsed > 0) args.historyLimit = parsed;
      i += 1;
    } else if (arg === '--repo' && next) {
      args.repo = next;
      i += 1;
    }
  }
  return args;
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  const cli = parseCliArgs(process.argv.slice(2));
  const { report, jsonPath, htmlPath } = await generateStatusSite(cli);
  console.log(
    `[status] ${report.overall.status.toUpperCase()}: ${report.overall.headline} ` +
      `(${report.overall.counts.operational}/${report.overall.counts.total} operational, ` +
      `${report.history.length} history ${report.history.length === 1 ? 'entry' : 'entries'})`,
  );
  console.log(`[status] Wrote ${jsonPath} and ${htmlPath}`);
}
