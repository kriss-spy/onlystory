import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  jpInfo,
  jpRelease,
  jpSnapshot,
} from '../src/downloads/ba/catalog-metadata.mjs';
import {
  BA_GL_SERVER_INFO_URL,
  BA_GL_ZMKIMU_URL,
  BA_JP_NOTICE_URL,
  BA_JP_POKEGUY_BASE,
  BA_JP_ZMKIMU_URL,
  GFL1_CN_CDN_FALLBACK_URL,
  GFL1_DATA_US_VERSION_URL,
  GFL1_RESDATA_CN_URL,
  GFL1_RESDATA_US_URL,
  GFL1_US_CDN_FALLBACK_URL,
  PJSK_MASTER_PROBE_URL,
  PJSK_STORAGE_PROBE_URL,
  boundedFetch,
  extractBundledJpRelease,
  extractJpPatchRoot,
  generateStatusSite,
  loadPreviousStatus,
  mergeStatusHistory,
  parseBaJpMaintenance,
  parseGfl1ResdataAssetUrl,
  parseJstTimestamp,
  probeUpstreamServices,
  renderStatusPageHtml,
} from './probe-upstream-status.mjs';

const VALID_HEX_KEY = 'a'.repeat(64);
const [BUNDLED_MAJOR, BUNDLED_MINOR] = jpRelease.split('.').map(Number);
const NEXT_JP_RELEASE = `${BUNDLED_MAJOR}.${BUNDLED_MINOR + 1}`;
const ROTATED_JP_SERVER_INFO = `https://yostar-serverinfo.bluearchiveyostar.com/r100_${BUNDLED_MINOR + 1}_nextexample123456.json`;
const ROTATED_JP_PATCH_ROOT =
  'https://prod-clientpatch.bluearchiveyostar.com/r100_nextpatchroot12345';
const BUNDLED_JP_PATCH_ROOT =
  'https://prod-clientpatch.bluearchiveyostar.com/r99_livepatchroot12345';

function makeResponse(body, { status = 200, headers = {}, url = '' } = {}) {
  const res = new Response(body, { status, headers });
  if (url) {
    Object.defineProperty(res, 'url', { value: url });
  }
  return res;
}

function createMockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url, method, headers: init.headers || {} });
    const handler = routes[url];
    if (!handler) {
      throw new Error(`Unexpected URL in mock fetch: ${method} ${url}`);
    }
    if (typeof handler === 'function') {
      return handler({ url, method, headers: init.headers || {} });
    }
    return handler.clone ? handler.clone() : handler;
  };
  return { fetchImpl, calls };
}

function buildHealthyRoutes({
  jpClientVersion = `${jpRelease}.400000`,
  maintenance = {
    StartDate: '2026-12-01T11:00:00',
    EndDate: '2026-12-01T19:00:00',
    Text: '定期メンテナンス中',
  },
  serverInfoUrl = jpInfo,
  patchRoot = BUNDLED_JP_PATCH_ROOT,
  isLivePublished = true,
  pokeguyVersion = `${NEXT_JP_RELEASE}.488433`,
  overrides = {},
} = {}) {
  const release = jpClientVersion.split('.').slice(0, 2).join('.');
  const usAssetUrl =
    'https://gfus-cdn.sunborngame.com/android/sample_us_bundle.ab';
  const cnAssetUrl =
    'https://gf-cn.cdn.sunborngame.com/pc3080/sample_cn_bundle.ab';

  return {
    [BA_JP_NOTICE_URL]: () =>
      makeResponse(
        JSON.stringify({
          LatestAndroidClientVersion: jpClientVersion,
          ServerStatus: 1,
          Maintenance: maintenance,
        }),
      ),
    [`${BA_JP_POKEGUY_BASE}version.txt`]: () => makeResponse(pokeguyVersion),
    [`${BA_JP_POKEGUY_BASE}${pokeguyVersion}/GameMainConfig.json`]: () =>
      makeResponse(JSON.stringify({ ServerInfoDataUrl: serverInfoUrl })),
    [serverInfoUrl]: () =>
      makeResponse(
        JSON.stringify({
          ConnectionGroups: [
            {
              Name: 'Prod-Audit',
              IsLivePublished: isLivePublished,
              OverrideConnectionGroups: [
                {
                  Name: release,
                  AddressablesCatalogUrlRoot: patchRoot,
                },
              ],
            },
          ],
        }),
      ),
    [`${patchRoot}/TableBundles/TableCatalog.bytes`]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'content-length': '1056472' },
      }),
    [`${jpSnapshot.resourceBaseUrl}/TableBundles/TableCatalog.bytes`]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'content-length': '999000' },
      }),
    [BA_JP_ZMKIMU_URL]: () => makeResponse(`${VALID_HEX_KEY}\n`),
    [BA_GL_SERVER_INFO_URL]: () =>
      makeResponse(JSON.stringify({ latest_build_version: '1.93.0' })),
    [BA_GL_ZMKIMU_URL]: () => makeResponse(`${VALID_HEX_KEY}\n`),
    [PJSK_STORAGE_PROBE_URL]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'content-length': '2048' },
      }),
    [PJSK_MASTER_PROBE_URL]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'content-length': '56309' },
      }),
    [GFL1_DATA_US_VERSION_URL]: () =>
      makeResponse(
        JSON.stringify({
          data_version: 'abc123',
          ab_version: '2026082516',
        }),
      ),
    [GFL1_RESDATA_US_URL]: () =>
      makeResponse(
        '{"resUrl":"http://gfus-cdn.sunborngame.com/android/","BaseAssetBundles":[{"resname":"sample_us_bundle"}]}',
        { status: 206 },
      ),
    [GFL1_RESDATA_CN_URL]: () =>
      makeResponse(
        '{"resUrl":"http://gf-cn.cdn.sunborngame.com/pc3080/","BaseAssetBundles":[{"resname":"sample_cn_bundle"}]}',
        { status: 206 },
      ),
    [usAssetUrl]: () => makeResponse(null, { status: 200 }),
    [cnAssetUrl]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
      }),
    [GFL1_US_CDN_FALLBACK_URL]: () => makeResponse(null, { status: 200 }),
    [GFL1_CN_CDN_FALLBACK_URL]: () =>
      makeResponse(null, {
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
      }),
    ...overrides,
  };
}

test('parses JST timestamps and classifies active, upcoming, past, and missing BA JP maintenance windows', () => {
  assert.equal(
    parseJstTimestamp('2026-12-23T11:00:00'),
    Date.parse('2026-12-23T02:00:00Z'),
  );
  assert.equal(
    parseJstTimestamp('2026-12-23 21:00'),
    Date.parse('2026-12-23T12:00:00Z'),
  );
  assert.ok(Number.isNaN(parseJstTimestamp('not-a-timestamp')));

  const notice = {
    LatestAndroidClientVersion: '1.76.484297',
    ServerStatus: 1,
    Maintenance: {
      StartDate: '2026-12-23T11:00:00',
      EndDate: '2026-12-23T21:00:00',
      Text: '定期メンテナンス中',
    },
  };

  const upcoming = parseBaJpMaintenance(
    notice,
    Date.parse('2026-12-23T01:59:59Z'),
  );
  assert.equal(upcoming.state, 'upcoming');
  assert.equal(upcoming.startJst, '2026-12-23 11:00 JST');
  assert.equal(upcoming.endJst, '2026-12-23 21:00 JST');
  assert.equal(upcoming.text, '定期メンテナンス中');

  const atStart = parseBaJpMaintenance(
    notice,
    Date.parse('2026-12-23T02:00:00Z'),
  );
  assert.equal(atStart.state, 'active');

  const during = parseBaJpMaintenance(
    notice,
    Date.parse('2026-12-23T07:30:00Z'),
  );
  assert.equal(during.state, 'active');

  const atEnd = parseBaJpMaintenance(
    notice,
    Date.parse('2026-12-23T12:00:00Z'),
  );
  assert.equal(atEnd.state, 'past');

  const none = parseBaJpMaintenance(
    { LatestClientVersion: '1.76.0' },
    Date.now(),
  );
  assert.equal(none.state, 'none');
  assert.equal(none.latestClientVersion, '1.76.0');
});

test('extracts bundled JP release and validates Prod-Audit patch roots', () => {
  assert.equal(extractBundledJpRelease(jpInfo), jpRelease);
  assert.equal(extractBundledJpRelease('https://example.com/other.json'), null);

  const valid = extractJpPatchRoot(
    {
      ConnectionGroups: [
        {
          Name: 'Prod-Audit',
          IsLivePublished: true,
          OverrideConnectionGroups: [
            {
              Name: NEXT_JP_RELEASE,
              AddressablesCatalogUrlRoot: `${ROTATED_JP_PATCH_ROOT}/`,
            },
          ],
        },
      ],
    },
    NEXT_JP_RELEASE,
  );
  assert.equal(valid.isLivePublished, true);
  assert.equal(valid.patchRoot, ROTATED_JP_PATCH_ROOT);

  const untrusted = extractJpPatchRoot(
    {
      ConnectionGroups: [
        {
          Name: 'Prod-Audit',
          IsLivePublished: true,
          OverrideConnectionGroups: [
            {
              Name: NEXT_JP_RELEASE,
              AddressablesCatalogUrlRoot: 'https://evil.example/patch',
            },
          ],
        },
      ],
    },
    NEXT_JP_RELEASE,
  );
  assert.equal(untrusted.patchRoot, null);
});

test('parses GFL1 resdata snippets safely and rejects untrusted hosts', () => {
  assert.equal(
    parseGfl1ResdataAssetUrl(
      '{"resUrl":"http://gfus-cdn.sunborngame.com/android/","resname":"abc123bundle"}',
      GFL1_US_CDN_FALLBACK_URL,
    ),
    'https://gfus-cdn.sunborngame.com/android/abc123bundle.ab',
  );
  assert.equal(
    parseGfl1ResdataAssetUrl(
      '{"resUrl":"https://evil.example/android/","resname":"abc123bundle"}',
      GFL1_US_CDN_FALLBACK_URL,
    ),
    GFL1_US_CDN_FALLBACK_URL,
  );
  assert.equal(
    parseGfl1ResdataAssetUrl('', GFL1_CN_CDN_FALLBACK_URL),
    GFL1_CN_CDN_FALLBACK_URL,
  );
});

test('boundedFetch caps downloaded bytes and cancels oversized streams', async () => {
  let chunksPulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(1024).fill(65));
      if (chunksPulled > 20) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });

  const result = await boundedFetch('https://example.test/large', {
    maxBytes: 1500,
    fetchImpl: async () => new Response(stream, { status: 200 }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.bytes.byteLength, 1500);
  assert.equal(cancelled, true);
  assert.ok(chunksPulled <= 3);
});

test('probes all upstream groups cleanly on bundled BA JP release and falls back from HEAD 405 to Range GET', async () => {
  const routes = buildHealthyRoutes({
    overrides: {
      [PJSK_STORAGE_PROBE_URL]: ({ method, headers }) => {
        if (method === 'HEAD') {
          return makeResponse(null, { status: 405 });
        }
        assert.equal(headers.Range, 'bytes=0-63');
        assert.ok(headers['User-Agent']?.includes('Mozilla/5.0'));
        return makeResponse('{"ok":true}', { status: 206 });
      },
    },
  });
  const { fetchImpl } = createMockFetch(routes);

  const report = await probeUpstreamServices({
    fetchImpl,
    nowMs: Date.parse('2026-12-23T15:00:00Z'),
  });

  assert.equal(report.overall.status, 'operational');
  assert.equal(report.overall.counts.total, 11);
  assert.equal(report.overall.counts.operational, 11);
  assert.equal(report.groups.length, 4);

  const pjsk = report.groups.find((g) => g.id === 'pjsk');
  const storage = pjsk.services.find((s) => s.id === 'pjsk-storage');
  assert.equal(storage.status, 'operational');
  assert.equal(storage.method, 'GET');
  assert.equal(storage.httpStatus, 206);

  const gfl1 = report.groups.find((g) => g.id === 'gfl1');
  const cnCdn = gfl1.services.find((s) => s.id === 'gfl1-cn-cdn');
  assert.equal(
    cnCdn.url,
    'https://gf-cn.cdn.sunborngame.com/pc3080/sample_cn_bundle.ab',
  );
  assert.match(cnCdn.detail, /CORS: \*/);
});

test('follows BA JP pokeguy rotation pointer on newer client release and probes TableCatalog.bytes on rotated root', async () => {
  const nextBuild = `${NEXT_JP_RELEASE}.488433`;
  const routes = buildHealthyRoutes({
    jpClientVersion: `${NEXT_JP_RELEASE}.484297`,
    serverInfoUrl: ROTATED_JP_SERVER_INFO,
    patchRoot: ROTATED_JP_PATCH_ROOT,
    pokeguyVersion: nextBuild,
  });
  const { fetchImpl, calls } = createMockFetch(routes);

  const report = await probeUpstreamServices({
    fetchImpl,
    nowMs: Date.parse('2026-12-23T15:00:00Z'),
  });

  assert.equal(report.overall.status, 'operational');
  const baJp = report.groups.find((g) => g.id === 'ba-jp');
  const serverInfo = baJp.services.find((s) => s.id === 'ba-jp-server-info');
  const tableCatalog = baJp.services.find(
    (s) => s.id === 'ba-jp-table-catalog',
  );

  assert.equal(serverInfo.url, ROTATED_JP_SERVER_INFO);
  assert.equal(serverInfo.meta.pokeguyBuild, nextBuild);
  assert.equal(
    tableCatalog.url,
    `${ROTATED_JP_PATCH_ROOT}/TableBundles/TableCatalog.bytes`,
  );
  assert.ok(calls.some((c) => c.url === `${BA_JP_POKEGUY_BASE}version.txt`));
});

test('classifies BA JP restricted endpoints as maintenance during an active JST maintenance window', async () => {
  const routes = buildHealthyRoutes({
    jpClientVersion: `${NEXT_JP_RELEASE}.484297`,
    serverInfoUrl: ROTATED_JP_SERVER_INFO,
    patchRoot: ROTATED_JP_PATCH_ROOT,
    isLivePublished: false,
    maintenance: {
      StartDate: '2026-12-23T11:00:00',
      EndDate: '2026-12-23T21:00:00',
      Text: '定期メンテナンス中',
    },
    overrides: {
      [`${ROTATED_JP_PATCH_ROOT}/TableBundles/TableCatalog.bytes`]: () =>
        makeResponse(null, { status: 403 }),
    },
  });
  const { fetchImpl } = createMockFetch(routes);

  const report = await probeUpstreamServices({
    fetchImpl,
    nowMs: Date.parse('2026-12-23T06:00:00Z'), // 15:00 JST
  });

  assert.equal(report.maintenance.baJp.state, 'active');
  assert.equal(report.overall.status, 'maintenance');
  const baJp = report.groups.find((g) => g.id === 'ba-jp');
  assert.equal(baJp.status, 'maintenance');
  assert.equal(
    baJp.services.find((s) => s.id === 'ba-jp-notice').status,
    'maintenance',
  );
  assert.equal(
    baJp.services.find((s) => s.id === 'ba-jp-server-info').status,
    'maintenance',
  );
  assert.equal(
    baJp.services.find((s) => s.id === 'ba-jp-table-catalog').status,
    'maintenance',
  );
  assert.equal(
    baJp.services.find((s) => s.id === 'ba-jp-zmkimu').status,
    'operational',
  );
});

test('marks timeouts, invalid payloads, and elevated latency accurately', async () => {
  const routes = buildHealthyRoutes({
    overrides: {
      [BA_GL_SERVER_INFO_URL]: () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
      [BA_GL_ZMKIMU_URL]: () => makeResponse('not-a-hex-key'),
      [PJSK_MASTER_PROBE_URL]: () => makeResponse(null, { status: 429 }),
    },
  });
  const { fetchImpl } = createMockFetch(routes);

  let fakeNow = 0;
  const nowPerf = () => {
    fakeNow += 100;
    return fakeNow;
  };

  const report = await probeUpstreamServices({
    fetchImpl,
    nowMs: Date.parse('2026-12-23T15:00:00Z'),
    nowPerf,
    degradedLatencyMs: 5000,
  });

  assert.equal(report.overall.status, 'degraded');
  assert.equal(report.overall.counts.down, 1);
  assert.equal(report.overall.counts.degraded, 2);

  const baGl = report.groups.find((g) => g.id === 'ba-gl');
  assert.equal(
    baGl.services.find((s) => s.id === 'ba-gl-server-info').status,
    'down',
  );
  assert.equal(
    baGl.services.find((s) => s.id === 'ba-gl-server-info').error,
    'Request timed out',
  );
  assert.equal(
    baGl.services.find((s) => s.id === 'ba-gl-zmkimu').status,
    'degraded',
  );

  const pjsk = report.groups.find((g) => g.id === 'pjsk');
  assert.equal(
    pjsk.services.find((s) => s.id === 'pjsk-master-db').status,
    'degraded',
  );
});

test('retains bounded rolling history, deduplicates timestamps, and ignores malformed entries', () => {
  const previous = {
    history: [
      {
        checkedAt: '2026-12-23T10:00:00.000Z',
        overallStatus: 'operational',
        services: {
          'ba-jp-notice': {
            status: 'operational',
            httpStatus: 200,
            latencyMs: 120,
          },
        },
      },
      { checkedAt: 'invalid-date', overallStatus: 'down', services: {} },
      {
        checkedAt: '2026-12-23T11:00:00.000Z',
        overallStatus: 'maintenance',
        services: {
          'ba-jp-notice': {
            status: 'maintenance',
            httpStatus: 200,
            latencyMs: 150,
          },
        },
      },
      {
        checkedAt: '2026-12-23T12:00:00.000Z',
        overallStatus: 'degraded',
        services: {
          'ba-jp-notice': { status: 'down', httpStatus: 503, latencyMs: 410 },
        },
      },
    ],
  };

  const current = {
    generatedAt: '2026-12-23T13:00:00.000Z',
    overall: { status: 'operational' },
    groups: [
      {
        services: [
          {
            id: 'ba-jp-notice',
            status: 'operational',
            httpStatus: 200,
            latencyMs: 95,
          },
        ],
      },
    ],
  };

  const merged = mergeStatusHistory(previous, current, 3);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((e) => e.checkedAt),
    [
      '2026-12-23T11:00:00.000Z',
      '2026-12-23T12:00:00.000Z',
      '2026-12-23T13:00:00.000Z',
    ],
  );
  assert.equal(merged[2].services['ba-jp-notice'].latencyMs, 95);

  // Deduplicating the same timestamp replaces in place without growing history
  const deduped = mergeStatusHistory({ history: merged }, current, 3);
  assert.equal(deduped.length, 3);
});

test('loadPreviousStatus returns null cleanly on 404 or missing file', async () => {
  const missingRemote = await loadPreviousStatus(
    'https://pages.example/status.json',
    {
      fetchImpl: async () => makeResponse('Not Found', { status: 404 }),
    },
  );
  assert.equal(missingRemote, null);

  const missingLocal = await loadPreviousStatus(
    path.join(os.tmpdir(), 'onlystory-nonexistent-status-file.json'),
  );
  assert.equal(missingLocal, null);
});

test('generateStatusSite writes status.json and accessible, XSS-safe index.html with theme toggle and maintenance details', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-status-'));
  try {
    const routes = buildHealthyRoutes({
      maintenance: {
        StartDate: '2026-12-23T11:00:00',
        EndDate: '2026-12-23T21:00:00',
        Text: '定期メンテナンス </script><img src=x onerror=alert(1)>',
      },
    });
    const { fetchImpl } = createMockFetch(routes);

    const priorPath = path.join(tmpDir, 'prev-status.json');
    await fs.writeFile(
      priorPath,
      JSON.stringify({
        history: [
          {
            checkedAt: '2026-12-23T01:00:00.000Z',
            overallStatus: 'operational',
            services: {
              'ba-jp-notice': {
                status: 'operational',
                httpStatus: 200,
                latencyMs: 180,
              },
            },
          },
        ],
      }),
      'utf8',
    );

    const outDir = path.join(tmpDir, 'site');
    const { report, jsonPath, htmlPath } = await generateStatusSite({
      outDir,
      previousStatusSource: priorPath,
      fetchImpl,
      nowMs: Date.parse('2026-12-23T01:30:00Z'), // 10:30 JST -> upcoming maintenance
      repo: 'kriss-spy/onlystory',
    });

    const writtenJson = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
    const writtenHtml = await fs.readFile(htmlPath, 'utf8');

    assert.equal(writtenJson.schemaVersion, 1);
    assert.equal(writtenJson.history.length, 2);
    assert.equal(writtenJson.maintenance.baJp.state, 'upcoming');

    // Theme support (Light / Dark / System + localStorage persistence)
    assert.match(writtenHtml, /data-theme-value="light"/);
    assert.match(writtenHtml, /data-theme-value="dark"/);
    assert.match(writtenHtml, /data-theme-value="system"/);
    assert.match(writtenHtml, /onlystory\.status\.theme/);
    assert.match(writtenHtml, /prefers-color-scheme: dark/);

    // Probe location note
    assert.match(writtenHtml, /GitHub Actions \(US\)/);
    assert.match(writtenHtml, /local network, ISP/);

    // Upcoming maintenance banner with JST window & escaped notice text
    assert.match(writtenHtml, /Upcoming Scheduled Maintenance/);
    assert.match(writtenHtml, /2026-12-23 11:00 JST/);
    assert.match(writtenHtml, /2026-12-23 21:00 JST/);
    assert.doesNotMatch(writtenHtml, /<img src=x onerror=alert\(1\)>/);
    assert.match(
      writtenHtml,
      /&lt;\/script&gt;&lt;img src=x onerror=alert\(1\)&gt;/,
    );

    // All 4 game groups rendered with badges & rolling history bars
    for (const group of report.groups) {
      assert.match(writtenHtml, new RegExp(`id="group-${group.id}"`));
    }
    assert.match(writtenHtml, /badge-operational/);
    assert.match(writtenHtml, /history-bar/);
    assert.match(writtenHtml, /HTTP 200/);

    // When maintenance is past, no maintenance banner is rendered
    const pastHtml = renderStatusPageHtml({
      ...writtenJson,
      maintenance: { baJp: { state: 'past' } },
    });
    assert.doesNotMatch(pastHtml, /ba-jp-maintenance-heading/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
