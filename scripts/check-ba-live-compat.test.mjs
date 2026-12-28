import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSqlJs } from '../src/downloads/ba/database.mjs';
import {
  activeMaintenanceWindow,
  applyCompatUpdates,
  auditExcelDatabase,
  formatReportMarkdown,
  readBundledJpKey,
} from './check-ba-live-compat.mjs';

test('activeMaintenanceWindow detects active JST maintenance and ignores outside windows', () => {
  const notice = {
    Maintenance: {
      StartDate: '2026-12-23T11:00:00',
      EndDate: '2026-12-23T21:00:00',
    },
  };
  assert.deepEqual(
    activeMaintenanceWindow(notice, Date.parse('2026-12-23T15:00:00+09:00')),
    { start: '2026-12-23T11:00:00', end: '2026-12-23T21:00:00' },
  );
  assert.equal(
    activeMaintenanceWindow(notice, Date.parse('2026-12-23T21:00:00+09:00')),
    null,
  );
  assert.equal(activeMaintenanceWindow({}), null);
});

test('applyCompatUpdates updates catalog-metadata, ba-config, and pipeline doc idempotently', () => {
  const dir = mkdtempSync(join(tmpdir(), 'onlystory-ba-compat-'));
  mkdirSync(join(dir, 'src/downloads/ba'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(
    join(dir, 'src/downloads/ba/catalog-metadata.mjs'),
    "export const jpRelease = '1.76';\nexport const jpInfo =\n  'https://yostar-serverinfo.bluearchiveyostar.com/r99_76_old.json';\n",
  );
  writeFileSync(
    join(dir, 'src/downloads/ba-config.ts'),
    `export const BUNDLED_BA_DATABASE_KEYS = {\n  jp: [\n    '${'1'.repeat(64)}',\n    '${'2'.repeat(64)}',\n  ],\n};\n`,
  );
  writeFileSync(
    join(dir, 'docs/blue-archive-pipeline.md'),
    'For 1.76 the app bundles the [official server-info URL](https://yostar-serverinfo.bluearchiveyostar.com/r99_76_old.json).\n',
  );

  const nextKey = 'a'.repeat(64);
  const nextUrl =
    'https://yostar-serverinfo.bluearchiveyostar.com/r100_77_new.json';
  const changed = applyCompatUpdates(dir, {
    release: '1.77',
    serverInfoUrl: nextUrl,
    keyHex: nextKey,
  });
  assert.deepEqual(changed, [
    'src/downloads/ba/catalog-metadata.mjs',
    'docs/blue-archive-pipeline.md',
    'src/downloads/ba-config.ts',
  ]);
  assert.equal(
    readBundledJpKey(join(dir, 'src/downloads/ba-config.ts')),
    nextKey,
  );
  // Preserves the snapshot fallback key at index 1.
  assert.match(
    readFileSync(join(dir, 'src/downloads/ba-config.ts'), 'utf8'),
    new RegExp(`'${'2'.repeat(64)}'`),
  );
  assert.match(
    readFileSync(join(dir, 'src/downloads/ba/catalog-metadata.mjs'), 'utf8'),
    /jpRelease = '1\.77'/,
  );
  assert.match(
    readFileSync(join(dir, 'docs/blue-archive-pipeline.md'), 'utf8'),
    /For 1\.77 the app bundles/,
  );
  // Second application is a no-op.
  assert.deepEqual(
    applyCompatUpdates(dir, {
      release: '1.77',
      serverInfoUrl: nextUrl,
      keyHex: nextKey,
    }),
    [],
  );
});

test('auditExcelDatabase reports missing tables cleanly and formats markdown summary', async () => {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  let bytes;
  try {
    db.exec(
      'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
    );
    bytes = db.export();
  } finally {
    db.close();
  }
  const audit = await auditExcelDatabase(bytes);
  assert.equal(audit.ok, false);
  assert.ok(audit.errors.some((e) => e.includes('ScenarioScriptDBSchema')));
  assert.ok(audit.errors.some((e) => e.includes('ScenarioModeDBSchema')));
  const md = formatReportMarkdown({
    status: 'needs-attention',
    checkedAt: '2026-12-23T06:00:00.000Z',
    audit,
    issues: audit.errors,
  });
  assert.match(md, /Blue Archive JP Live Compatibility Report/);
  assert.match(md, /Action required/);
});

test('live reader monitor rejects stale catalog paths and unresolved cues before browser playback', async () => {
  const { validatePlan } = await import('./check-ba-live-reader.mjs');
  const track = {
    role: 'bgm',
    filename: 'Theme_242.ogg',
    url: 'https://example.org/MediaResources/GameData/Audio/BGM/Theme_242.ogg',
    bytes: 123,
    crc: '456',
  };
  const plan = {
    inputs: [
      track,
      {
        role: 'video',
        filename: '10058_Title_Video.mp4',
        url: 'https://example.org/MediaResources/Scenario/Event/10058_Title_Video.mp4',
        bytes: 123,
        crc: '456',
      },
    ],
    assets: {
      backgrounds: { 1: {} },
      music: { 242: {} },
      sounds: { SE_Cartoon_02: 'test.wav' },
    },
    models: [{}],
    missing: [],
  };
  validatePlan(plan, 10058005);
  const titleMovie = {
    ...plan,
    missing: [
      {
        kind: 'movie-soundtrack',
        reference: 'Scenario/Event/10058_Title_Sound.ogg',
      },
    ],
  };
  validatePlan(titleMovie, 10058005);
  assert.throws(
    () => validatePlan({ ...titleMovie, inputs: [track] }, 10058005),
    /lost its title movie/,
  );
  assert.throws(
    () =>
      validatePlan(
        {
          ...titleMovie,
          missing: [
            ...titleMovie.missing,
            { kind: 'sound', reference: 'other.wav' },
          ],
        },
        10058005,
      ),
    /unresolved references/,
  );
  assert.throws(
    () =>
      validatePlan(
        {
          ...plan,
          inputs: [
            plan.inputs[1],
            {
              ...track,
              url: 'https://example.org/MediaResources/audio/bgm/theme_242',
            },
          ],
        },
        10058005,
      ),
    /invalid bgm/,
  );
  assert.throws(
    () =>
      validatePlan(
        { ...plan, missing: [{ kind: 'background', reference: 'Image' }] },
        10060005,
      ),
    /unresolved references/,
  );
  assert.throws(
    () =>
      validatePlan(
        { ...plan, assets: { ...plan.assets, music: {} } },
        10058005,
      ),
    /BGM 242/,
  );
  assert.match(
    formatReportMarkdown({
      status: 'ok',
      checkedAt: 'now',
      reader: {
        group: 10058005,
        latestGroup: 10060005,
        passages: 30,
        backgrounds: 2,
      },
    }),
    /Imported 30 passages with 2 verified backgrounds/,
  );
});

test('background-only reader sample permits omitted packs and rejects scene regressions', async () => {
  const { validateSampleWarnings } = await import('./check-ba-live-reader.mjs');
  const expected = [
    'Missing BA Sound: SE_Cartoon_02',
    'Unresolved character-bundle: iori_spr',
    'Missing movie for 10058005:55: 10058',
  ];
  validateSampleWarnings(expected);
  assert.throws(
    () => validateSampleWarnings([...expected, 'Missing BA background: plaza']),
    /plaza/,
  );
});
