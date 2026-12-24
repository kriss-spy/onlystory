#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceDownloader } from '../desktop/source-downloader.cjs';
import {
  baSqlCipherKeyUrl,
  excelFromTableBytes,
  jpInfo,
  jpRelease,
  parseBaSqlCipherKey,
} from '../src/downloads/ba/catalog-metadata.mjs';
import {
  canDecryptDatabase,
  decodeRow,
  decryptDatabase,
  loadSqlJs,
} from '../src/downloads/ba/database.mjs';
import jpSchema from './ba-jp-schema-1.73.json' with { type: 'json' };

const NOTICE_INDEX_URL =
  'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json';
const POKEGUY_BASE = 'https://ba.pokeguy.dev/com.YostarJP.BlueArchive/';

const CHECKED_TABLES = [
  { table: 'ScenarioScriptDBSchema', type: 'ScenarioScriptExcel' },
  {
    table: 'ScenarioCharacterNameDBSchema',
    type: 'ScenarioCharacterNameExcel',
  },
  {
    table: 'LocalizeDBSchema',
    type: 'LocalizeExcel',
    fields: new Set(['Key', 'Jp']),
  },
  { table: 'ScenarioBGNameDBSchema', type: 'ScenarioBGNameExcel' },
  { table: 'BGMDBSchema', type: 'BGMExcel' },
  { table: 'ScenarioTransitionDBSchema', type: 'ScenarioTransitionExcel' },
  {
    table: 'EventContentSeasonDBSchema',
    type: 'EventContentSeasonExcel',
    fields: new Set(['EventContentId', 'Name', 'EventContentOpenTime']),
  },
  {
    table: 'EventContentScenarioDBSchema',
    type: 'EventContentScenarioExcel',
    fields: new Set(['Id', 'EventContentId', 'Order', 'ScenarioGroupId']),
  },
];

const SCENARIO_MODE_BASE_FIELDS = new Set([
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
]);

function projectSchema(schema, typeName, fields) {
  if (!fields) return schema;
  const type = schema.types[typeName];
  if (!type) return schema;
  return {
    ...schema,
    types: {
      ...schema.types,
      [typeName]: {
        ...type,
        fields: type.fields.filter((f) => fields.has(f.name)),
      },
    },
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

export function activeMaintenanceWindow(notice, now = Date.now()) {
  const m = notice?.Maintenance;
  if (!m || typeof m !== 'object') return null;
  const parse = (value) => {
    if (typeof value !== 'string') return NaN;
    const trimmed = value.trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) return NaN;
    return Date.parse(trimmed + '+09:00');
  };
  const startMs = parse(m.StartDate);
  const endMs = parse(m.EndDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (now < startMs || now >= endMs) return null;
  return {
    start: m.StartDate.trim(),
    end: m.EndDate.trim(),
  };
}

export async function auditExcelDatabase(plainBytes, schema = jpSchema) {
  const SQL = await loadSqlJs();
  const db = new SQL.Database(plainBytes);
  const tables = {};
  const errors = [];
  try {
    const groupIds = new Set();
    for (const { table, type, fields } of CHECKED_TABLES) {
      const exists = db.exec(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`,
      );
      if (!exists.length) {
        tables[table] = { rows: 0, errors: 1, firstError: 'Table missing' };
        errors.push(`${table}: table is missing from ExcelDB.db`);
        continue;
      }
      const effective = projectSchema(schema, type, fields);
      const stmt = db.prepare(`SELECT Bytes FROM "${table}" ORDER BY rowid`);
      let rows = 0;
      let errCount = 0;
      let firstError = '';
      try {
        while (stmt.step()) {
          rows++;
          const [blob] = stmt.get();
          try {
            const decoded = decodeRow(blob, type, effective);
            if (table === 'ScenarioScriptDBSchema' && decoded.GroupId)
              groupIds.add(Number(decoded.GroupId));
          } catch (error) {
            errCount++;
            if (!firstError) firstError = error.message;
          }
        }
      } finally {
        stmt.free();
      }
      tables[table] = {
        rows,
        errors: errCount,
        ...(firstError ? { firstError } : {}),
      };
      if (rows === 0) errors.push(`${table}: decoded 0 rows`);
      else if (errCount > 0)
        errors.push(
          `${table}: ${errCount}/${rows} rows failed (${firstError})`,
        );
    }

    // Verify ScenarioModeDBSchema base fields (0..12) + BackScenarioGroupId shift probe.
    const modeExists = db.exec(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='ScenarioModeDBSchema'`,
    );
    if (!modeExists.length) {
      tables.ScenarioModeDBSchema = {
        rows: 0,
        errors: 1,
        firstError: 'Table missing',
      };
      errors.push('ScenarioModeDBSchema: table is missing from ExcelDB.db');
    } else {
      const baseSchema = projectSchema(
        schema,
        'ScenarioModeExcel',
        SCENARIO_MODE_BASE_FIELDS,
      );
      const rawRows =
        db.exec('SELECT Bytes FROM "ScenarioModeDBSchema" ORDER BY rowid')[0]
          ?.values ?? [];
      let errCount = 0;
      let firstError = '';
      const validBlobs = [];
      for (const [blob] of rawRows) {
        try {
          decodeRow(blob, 'ScenarioModeExcel', baseSchema);
          validBlobs.push(blob);
        } catch (error) {
          errCount++;
          if (!firstError) firstError = error.message;
        }
      }
      const baseBackIndex =
        schema.types.ScenarioModeExcel.fields.find(
          (f) => f.name === 'BackScenarioGroupId',
        )?.field.index ?? 18;
      let detectedShift = null;
      for (let delta = 0; delta <= 4; delta++) {
        let valid = true;
        let sawVector = false;
        let matchedGroup = false;
        for (const blob of validBlobs) {
          const vec = readOptionalInt64VectorAt(blob, baseBackIndex + delta);
          if (vec === undefined) {
            valid = false;
            break;
          }
          if (vec && vec.length) {
            sawVector = true;
            if (vec.some((id) => groupIds.has(id))) matchedGroup = true;
          }
        }
        if (valid && (matchedGroup || (!sawVector && delta === 0))) {
          detectedShift = delta;
          break;
        }
      }
      tables.ScenarioModeDBSchema = {
        rows: rawRows.length,
        errors: errCount,
        backScenarioShift: detectedShift,
        ...(firstError ? { firstError } : {}),
      };
      if (rawRows.length === 0)
        errors.push('ScenarioModeDBSchema: decoded 0 rows');
      else if (errCount > 0)
        errors.push(
          `ScenarioModeDBSchema: ${errCount}/${rawRows.length} base rows failed (${firstError})`,
        );
      else if (detectedShift === null)
        errors.push(
          'ScenarioModeDBSchema: BackScenarioGroupId shifted beyond +0..+4 probe range',
        );
    }

    return {
      ok: errors.length === 0,
      scenarioGroups: groupIds.size,
      tables,
      errors,
    };
  } finally {
    db.close();
  }
}

export function readBundledJpKey(configPath) {
  const text = readFileSync(configPath, 'utf8');
  const match =
    /BUNDLED_BA_DATABASE_KEYS[\s\S]*?jp:\s*\[\s*'([a-f0-9]{64})'/i.exec(text);
  if (!match)
    throw Error(
      'Could not locate BUNDLED_BA_DATABASE_KEYS.jp[0] in ba-config.ts',
    );
  return match[1].toLowerCase();
}

export function applyCompatUpdates(
  rootDir,
  { release, serverInfoUrl, keyHex },
) {
  const changed = [];

  if (release && serverInfoUrl) {
    if (!/^\d+\.\d+$/.test(release))
      throw Error(`Invalid JP release: ${release}`);
    if (
      !/^https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json$/.test(
        serverInfoUrl,
      )
    )
      throw Error(`Invalid JP server-info URL: ${serverInfoUrl}`);
    const metaPath = resolve(rootDir, 'src/downloads/ba/catalog-metadata.mjs');
    const prev = readFileSync(metaPath, 'utf8');
    let next = prev.replace(
      /export const jpRelease = '[^']+';/,
      `export const jpRelease = '${release}';`,
    );
    next = next.replace(
      /export const jpInfo =\s*'https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json';/,
      `export const jpInfo =\n  '${serverInfoUrl}';`,
    );
    if (next !== prev) {
      writeFileSync(metaPath, next, 'utf8');
      changed.push('src/downloads/ba/catalog-metadata.mjs');
    }

    const docPath = resolve(rootDir, 'docs/blue-archive-pipeline.md');
    const prevDoc = readFileSync(docPath, 'utf8');
    const nextDoc = prevDoc.replace(
      /For \d+\.\d+ the app bundles the \[official server-info URL\]\(https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json\)\./,
      `For ${release} the app bundles the [official server-info URL](${serverInfoUrl}).`,
    );
    if (nextDoc !== prevDoc) {
      writeFileSync(docPath, nextDoc, 'utf8');
      changed.push('docs/blue-archive-pipeline.md');
    }
  }

  if (keyHex) {
    if (!/^[a-f0-9]{64}$/i.test(keyHex))
      throw Error(`Invalid SQLCipher key: ${keyHex}`);
    const normalized = keyHex.toLowerCase();
    const configPath = resolve(rootDir, 'src/downloads/ba-config.ts');
    const prev = readFileSync(configPath, 'utf8');
    const next = prev.replace(
      /(BUNDLED_BA_DATABASE_KEYS[\s\S]*?jp:\s*\[\s*)'[a-f0-9]{64}'/i,
      `$1'${normalized}'`,
    );
    if (next !== prev) {
      writeFileSync(configPath, next, 'utf8');
      changed.push('src/downloads/ba-config.ts');
    }
  }

  return changed;
}

export function formatReportMarkdown(report) {
  const lines = [
    `## Blue Archive JP Live Compatibility Report`,
    '',
    `- **Status:** \`${report.status}\``,
    `- **Checked at:** ${report.checkedAt}`,
  ];
  if (report.live) {
    lines.push(
      `- **Live release:** \`JP ${report.live.release}\` (client \`${report.live.clientVersion}\`)`,
      `- **Server info:** \`${report.live.serverInfoUrl}\``,
      `- **Patch root:** \`${report.live.resourceBaseUrl}\``,
    );
  }
  if (report.maintenance) {
    lines.push(
      `- **Scheduled maintenance:** ${report.maintenance.start} → ${report.maintenance.end} JST`,
    );
  }
  if (report.drift?.length) {
    lines.push('', '### Drift detected');
    for (const item of report.drift) lines.push(`- ${item}`);
  }
  if (report.changedFiles?.length) {
    lines.push('', '### Files updated');
    for (const file of report.changedFiles) lines.push(`- \`${file}\``);
  }
  if (report.audit) {
    lines.push(
      '',
      `### Database audit (${report.audit.scenarioGroups} scenario groups)`,
    );
    for (const [name, stats] of Object.entries(report.audit.tables)) {
      const shift =
        stats.backScenarioShift !== undefined
          ? `, BackScenarioGroupId shift +${stats.backScenarioShift}`
          : '';
      lines.push(
        `- \`${name}\`: ${stats.rows} rows, ${stats.errors} errors${shift}${stats.firstError ? ` (${stats.firstError})` : ''}`,
      );
    }
  }
  if (report.reader) {
    const { group, latestGroup, passages, backgrounds } = report.reader;
    lines.push(
      '',
      '### Live reader',
      `- Planned event groups ${group} and ${latestGroup} against the live media and bundle catalogs.`,
      `- Imported ${passages} passages with ${backgrounds} verified backgrounds for group ${group} and rendered its opening offline. Audio and character packs were checked by reference only.`,
    );
  }
  if (report.issues?.length) {
    lines.push('', '### Action required');
    for (const item of report.issues) lines.push(`- ${item}`);
  }
  return lines.join('\n') + '\n';
}

async function runCli() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const reportIdx = args.indexOf('--report');
  const reportPath = reportIdx >= 0 ? args[reportIdx + 1] : null;
  const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const downloader = new SourceDownloader(
    resolve(rootDir, '.cache/ba-sync'),
    [],
  );

  const report = {
    status: 'ok',
    checkedAt: new Date().toISOString(),
    bundled: {
      release: jpRelease,
      serverInfoUrl: jpInfo,
      keyHex: readBundledJpKey(resolve(rootDir, 'src/downloads/ba-config.ts')),
    },
    drift: [],
    issues: [],
    changedFiles: [],
  };

  const fetchJson = async (url, maxBytes = 16 * 1024 * 1024) => {
    const { bytes } = await downloader.fetchAllowlisted(url, { maxBytes });
    return JSON.parse(new TextDecoder().decode(bytes));
  };

  const finish = () => {
    const summary = formatReportMarkdown(report);
    if (reportPath) {
      writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    }
    process.stdout.write(summary);
    if (report.status === 'needs-attention') process.exitCode = 2;
  };

  let notice;
  try {
    notice = await fetchJson(NOTICE_INDEX_URL);
  } catch (error) {
    report.status = 'needs-attention';
    report.issues.push(`Failed to fetch Yostar notice index: ${error.message}`);
    return finish();
  }

  const maintenance = activeMaintenanceWindow(notice);
  if (maintenance) report.maintenance = maintenance;

  const clientVersion =
    notice?.LatestAndroidClientVersion ?? notice?.LatestClientVersion;
  const release =
    typeof clientVersion === 'string'
      ? /^(\d+\.\d+)\.\d+$/.exec(clientVersion)?.[1]
      : null;
  if (!release) {
    report.status = 'needs-attention';
    report.issues.push(
      `Unexpected LatestAndroidClientVersion in notice index: ${String(clientVersion)}`,
    );
    return finish();
  }

  let serverInfoUrl = jpInfo;
  if (release !== jpRelease) {
    try {
      const { bytes: versionBytes } = await downloader.fetchAllowlisted(
        POKEGUY_BASE + 'version.txt',
        { maxBytes: 1024 },
      );
      const build = new TextDecoder().decode(versionBytes).trim();
      if (!/^\d+\.\d+\.\d+$/.test(build) || !build.startsWith(release + '.')) {
        if (maintenance) {
          report.status = 'maintenance';
          return finish();
        }
        report.status = 'needs-attention';
        report.issues.push(
          `JP client rotated to ${release} (${clientVersion}), but ba.pokeguy.dev still reports ${build}.`,
        );
        return finish();
      }
      const config = await fetchJson(
        `${POKEGUY_BASE}${build}/GameMainConfig.json`,
        64 * 1024,
      );
      serverInfoUrl = config?.ServerInfoDataUrl;
      if (
        typeof serverInfoUrl !== 'string' ||
        !/^https:\/\/yostar-serverinfo\.bluearchiveyostar\.com\/[\w-]+\.json$/.test(
          serverInfoUrl,
        )
      ) {
        report.status = 'needs-attention';
        report.issues.push(
          `Invalid ServerInfoDataUrl for JP ${build}: ${String(serverInfoUrl)}`,
        );
        return finish();
      }
    } catch (error) {
      if (maintenance) {
        report.status = 'maintenance';
        return finish();
      }
      report.status = 'needs-attention';
      report.issues.push(
        `Failed to resolve rotated JP ${release} server-info URL: ${error.message}`,
      );
      return finish();
    }
  }

  let serverInfo;
  try {
    serverInfo = await fetchJson(serverInfoUrl, 1024 * 1024);
  } catch (error) {
    if (maintenance) {
      report.status = 'maintenance';
      return finish();
    }
    report.status = 'needs-attention';
    report.issues.push(
      `Failed to fetch server info ${serverInfoUrl}: ${error.message}`,
    );
    return finish();
  }

  const group = serverInfo?.ConnectionGroups?.find(
    (g) => g?.Name === 'Prod-Audit',
  );
  const resourceBaseUrl = group?.OverrideConnectionGroups?.findLast(
    (g) => g?.Name === release,
  )?.AddressablesCatalogUrlRoot?.replace(/\/$/, '');
  if (
    group?.IsLivePublished !== true ||
    !resourceBaseUrl ||
    !/^https:\/\/prod-clientpatch\.bluearchiveyostar\.com\/[\w-]+$/.test(
      resourceBaseUrl,
    )
  ) {
    if (maintenance) {
      report.status = 'maintenance';
      return finish();
    }
    report.status = 'needs-attention';
    report.issues.push(
      `JP ${release} is not published in Prod-Audit (${serverInfoUrl}).`,
    );
    return finish();
  }

  report.live = {
    clientVersion,
    release,
    serverInfoUrl,
    resourceBaseUrl,
  };

  if (release !== jpRelease || serverInfoUrl !== jpInfo) {
    report.drift.push(
      `JP release/server-info changed: ${jpRelease} (${jpInfo}) → ${release} (${serverInfoUrl})`,
    );
  }

  let excelEntry;
  try {
    const { bytes } = await downloader.fetchAllowlisted(
      `${resourceBaseUrl}/TableBundles/TableCatalog.bytes`,
      { maxBytes: 32 * 1024 * 1024 },
    );
    excelEntry = excelFromTableBytes(bytes);
  } catch (error) {
    if (maintenance) {
      report.status = 'maintenance';
      return finish();
    }
    report.status = 'needs-attention';
    report.issues.push(
      `Failed to read TableCatalog.bytes from ${resourceBaseUrl}: ${error.message}`,
    );
    return finish();
  }

  let dbBytes;
  try {
    dbBytes = await downloader.readCatalogAsset({
      url: `${resourceBaseUrl}/TableBundles/ExcelDB.db`,
      bytes: excelEntry.Size,
      crc: String(excelEntry.Crc),
      filename: 'ExcelDB.db',
    });
  } catch (error) {
    if (maintenance) {
      report.status = 'maintenance';
      return finish();
    }
    report.status = 'needs-attention';
    report.issues.push(`Failed to download ExcelDB.db: ${error.message}`);
    return finish();
  }

  let activeKey = report.bundled.keyHex;
  if (!(await canDecryptDatabase(dbBytes, activeKey))) {
    let remoteKey = null;
    try {
      const { bytes } = await downloader.fetchAllowlisted(
        baSqlCipherKeyUrl('jp'),
        { maxBytes: 256 },
      );
      remoteKey = parseBaSqlCipherKey(bytes);
    } catch (error) {
      report.issues.push(
        `Bundled JP key failed page-1 auth and remote key fetch failed: ${error.message}`,
      );
    }
    if (remoteKey && (await canDecryptDatabase(dbBytes, remoteKey))) {
      report.drift.push(`JP SQLCipher key rotated to ${remoteKey}`);
      activeKey = remoteKey;
    } else {
      report.status = 'needs-attention';
      report.issues.push(
        `Neither bundled JP key nor ba.zmkimu.com/jp authenticated JP ${release} ExcelDB.db.`,
      );
      return finish();
    }
  }

  const plainBytes = await decryptDatabase(dbBytes, activeKey);
  const audit = await auditExcelDatabase(plainBytes, jpSchema);
  report.audit = audit;
  if (!audit.ok) {
    report.status = 'needs-attention';
    report.issues.push(...audit.errors);
    return finish();
  }

  if (args.includes('--reader')) {
    try {
      const { checkLiveReader } = await import('./check-ba-live-reader.mjs');
      report.reader = await checkLiveReader(
        plainBytes,
        resourceBaseUrl,
        downloader,
      );
    } catch (error) {
      report.status = maintenance ? 'maintenance' : 'needs-attention';
      report.issues.push(
        `Live reader compatibility check failed: ${error.message}`,
      );
      return finish();
    }
  }

  if (report.drift.length > 0) {
    if (apply) {
      report.changedFiles = applyCompatUpdates(rootDir, {
        release,
        serverInfoUrl,
        keyHex: activeKey,
      });
      report.status = report.changedFiles.length ? 'updated' : 'ok';
    } else {
      report.status = 'drift';
    }
  }

  finish();
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runCli().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
