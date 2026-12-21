// Run node scripts/build-ba-search.mjs after syncing the pinned JP and
// Global catalogs. Only title metadata, names and speaking roles are exported.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  loadSqlJs,
  decodeRow,
  decryptDatabase,
} from '../src/downloads/ba/database.mjs';
import { compileStory } from './ba-story.mjs';
import { format } from 'prettier';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const gl = json('scripts/ba-gl-schema-1.93.json');
const jp = json('scripts/ba-jp-schema-1.73.json');
const { localization } = json('src/downloads/ba/recipe.json');
const catalog = json('src/downloads/ba/catalog.json');
const { recipe } = catalog.find((d) => d.group !== 11000);
const { source } = JSON.parse(
  gunzipSync(readFileSync('src/downloads/ba/recipes/' + recipe)),
);
const SQL = await loadSqlJs();

async function openDatabase(schema, config) {
  const raw = readFileSync('.cache/ba-sync/dynamic/' + schema.databaseSha256);
  if (createHash('sha256').update(raw).digest('hex') !== schema.databaseSha256)
    throw Error('Cached database mismatch for ' + schema.gameVersion);
  return new SQL.Database(await decryptDatabase(raw, config.key));
}

function characters(db, schema) {
  return db
    .exec('SELECT Bytes FROM ScenarioCharacterNameDBSchema ORDER BY rowid')[0]
    .values.map(([blob]) =>
      decodeRow(blob, 'ScenarioCharacterNameExcel', schema),
    );
}

function nameDictionary(rows) {
  // Only discrete, named speakers. Exclude anonymous roles, combined speakers,
  // unidentified characters and labels tied to the plot or character costumes.
  const extra = new Set(
    '初音ミク 御坂美琴 食蜂操祈 佐天涙子 ニヤニヤ教授 黒服 柴大将 白兎 地下生活者 ネズ助'.split(
      ' ',
    ),
  );
  const roles = new Set(
    'プレジデント ジェネラル オペレーター ロボット ボス ピッチングマシン ウェイター コンビニバイト アナウンサー バニーガール・ガード ラウンジガイド チンピラ シスターフッド ムシクイーンチャンピオン ウェイトレス マスター スタッフ チーター スケバン デカグラマトンオートマタ ニュース バンドボーカル ブローカー カイザーセキュリティガード ガイド アナウンス カメラマン アルバイト ナレーション ゲームマシン モニター カスタマースタッフ スケバンリーダー コーチ カラス マネージャー レイバー ギャングメンバー ガチョウ ラフティングガイド'.split(
      ' ',
    ),
  );
  const clean = (value) => (value ?? '').trim();
  const names = {};
  for (const [jp, group] of Object.entries(
    Object.groupBy(rows, (r) => clean(r.NameJP)),
  ).sort()) {
    if (
      !extra.has(jp) &&
      (!/^[\p{Script=Katakana}ー・]+$/u.test(jp) || roles.has(jp))
    )
      continue;
    // Accept only names that agree across all variants in each locale.
    const aliases = [];
    for (const key of ['NameEN', 'NameKR', 'NameTW', 'NameTH']) {
      const variants = new Set(group.map((r) => clean(r[key])).filter(Boolean));
      const [alias] = variants;
      if (variants.size !== 1 || /[?？&＆<>]/.test(alias) || alias === jp)
        continue;
      aliases.push(alias);
    }
    if (aliases.length && group.every((r) => clean(r.NameEN) === aliases[0]))
      names[jp] = [...new Set(aliases)];
  }

  return names;
}

function speakingCast(db, names) {
  const cast = {};
  const charactersTable = { DataList: characters(db, jp) };
  let group;
  let content = [];
  function publish() {
    if (group === undefined) return;
    // Use the reader’s own rules for speaker slots, #na lines, authored
    // corrections and communication portraits. Never infer cast from models.
    const actors = new Set();
    try {
      const chapter = compileStory(
        { GroupId: group, content },
        charactersTable,
        { tolerant: true },
      );
      for (const { speaker } of chapter.nodes)
        if (Object.hasOwn(names, speaker)) actors.add(speaker);
    } catch (error) {
      if (error.message !== 'BA import: no Japanese passages') throw error;
    }
    cast[group] = [...actors].sort();
  }
  const rows = db.prepare(
    'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY GroupId, rowid',
  );
  try {
    while (rows.step()) {
      const [id, blob] = rows.get();
      if (id !== group) {
        publish();
        group = id;
        content = [];
      }
      const row = decodeRow(blob, 'ScenarioScriptExcel', jp);
      if (row.GroupId !== id) throw Error('Scenario group mismatch: ' + id);
      if (!row.TeenMode) content.push(row);
    }
    publish();
  } finally {
    rows.free();
  }
  return cast;
}

const globalDb = await openDatabase(gl, localization);
const names = nameDictionary(characters(globalDb, gl));
globalDb.close();
const jpDb = await openDatabase(jp, source);
const cast = speakingCast(jpDb, names);
const modes = jpDb
  .exec('SELECT Bytes FROM ScenarioModeDBSchema ORDER BY rowid')[0]
  .values.map(([blob]) => decodeRow(blob, 'ScenarioModeExcel', jp))
  .filter((mode) => mode.Open && !mode.Hide);
jpDb.close();

const collections = {};
for (const { collectionId, story, group } of json('scripts/ba-library.json')) {
  (collections[collectionId] ??= { title: story, groups: [] }).groups.push(
    group,
  );
}
const file = 'src/ba-search-index.json';
writeFileSync(
  file,
  await format(JSON.stringify({ collections, names, cast }), {
    filepath: file,
  }),
);

// SpecialOperation is discovered by live sync but absent from ba-library.json.
const groups = (mode) => [
  ...mode.FrontScenarioGroupId,
  ...mode.BackScenarioGroupId,
];
const ex = modes.filter(
  (mode) => mode.ModeType === 'SpecialOperation' && mode.SubType === 'Series1',
);
const chapters = Object.values(
  Object.groupBy(ex, (mode) => mode.ChapterId),
).map((rows) => rows.sort((a, b) => a.EpisodeId - b.EpisodeId).flatMap(groups));
const starts = new Set([
  ...Object.entries(collections)
    .filter(([key]) => /^ba-jp-(?:main-|prologue)/.test(key))
    .map(([, collection]) => collection.groups[0]),
  ...chapters.map((chapter) => chapter[0]),
]);
const modeEnds = new Map(
  modes.map((mode) => [mode.ModeId, groups(mode).at(-1)]),
);
const prereqs = {};
for (const mode of modes) {
  const first = groups(mode)[0];
  if (!starts.has(first) || !mode.ClearedModeId.length) continue;
  prereqs[first] = mode.ClearedModeId.map((id) => {
    const end = modeEnds.get(id);
    if (!end) throw Error('Missing BA prerequisite ' + id);
    return end;
  });
}
const routeFile = 'src/ba-route-data.json';
writeFileSync(
  routeFile,
  await format(JSON.stringify({ version: jp.gameVersion, chapters, prereqs }), {
    filepath: routeFile,
  }),
);
