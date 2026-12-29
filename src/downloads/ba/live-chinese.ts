import snapshot from '../../../desktop/cn-snapshot.json';
import { matchBaChinese } from '../../../scripts/ba-localization.mjs';
import { scriptNameHash } from '../../../scripts/ba-script-name.mjs';
import type { BaLiveSyncOptions } from '../ba-live';
import type { Episode } from '../../model';
import { captionTimeline, baTimeline } from '../../playback/ba/cutscene';
import { mergeEventRows } from '../ba-event-chapters';
import type { BaLiveRecipe, DynamicRecipeRecord } from '../user-catalog';
import { captionKeys } from './cutscenes';
import { decodeRow, loadSqlJs } from './database.mjs';
import { sha256 } from './output-cache.mjs';

// Read just the fields needed from CN 3.0.2. Its localized strings are
// in the Korean slots. Do not read TextJp, Global TextTw or a custom schema.
function field(name: string, index: number, cs_type = 'System.String') {
  return { name, field: { index, cs_type } };
}
const schema = {
  enums: {},
  types: {
    ScenarioScriptExcel: {
      fields: [
        field('GroupId', 0, 'System.Int64'),
        field('SelectionGroup', 1, 'System.Int64'),
        field('ScriptKr', 8),
      ],
    },
    ScenarioCharacterNameExcel: {
      fields: [field('CharacterName', 0, 'System.UInt32'), field('NameKR', 2)],
    },
    LocalizeExcel: {
      fields: [field('Key', 0, 'System.UInt32'), field('Kr', 1)],
    },
  },
};

export async function readChineseDatabase(options: BaLiveSyncOptions) {
  const { url, bytes: size, crc, sha256: digest } = snapshot;
  const spec = {
    url,
    bytes: size,
    crc,
    sha256: digest,
    filename: 'ExcelDB.db',
  };
  const { signal } = options;
  const desktop =
    typeof window !== 'undefined' ? window.onlystoryDesktop : undefined;
  const extract =
    options.extractBaCatalog ??
    (!options.readCatalogAsset && !options.fetchImpl
      ? desktop?.extractBaCatalog
      : undefined);
  const ids = captionKeys.map(scriptNameHash);
  if (extract) {
    const data = await extract({
      spec,
      region: 'cn',
      schema,
      keyCandidates: [],
      allowRemoteKey: false,
      allowShiftProbe: false,
    });
    signal?.throwIfAborted();
    const names = new Map<number, string>(
      data.characters.map((row) => [row.CharacterName, row.NameKR]),
    );
    const captions = new Map(data.localizeEntries);
    return {
      groups: new Map(data.groupRows),
      names,
      captions: ids.map((id) => captions.get(id) ?? ''),
    };
  }
  const read = options.readCatalogAsset ?? desktop?.readCatalogAsset;
  let bytes: Uint8Array<ArrayBuffer>;
  if (read) bytes = await read(spec);
  else if (options.fetchImpl) {
    const response = await options.fetchImpl(url, {
      signal,
      credentials: 'omit',
    });
    if (!response.ok)
      throw Error('Mainland Blue Archive database unavailable.');
    bytes = new Uint8Array(await response.arrayBuffer());
  } else throw Error('Missing Blue Archive database transport.');
  signal?.throwIfAborted();
  if (
    bytes.length !== snapshot.bytes ||
    (await sha256(bytes)) !== snapshot.sha256
  )
    throw Error('Unexpected mainland Blue Archive database.');
  signal?.throwIfAborted();
  const SQL = await loadSqlJs();
  const db = new SQL.Database(bytes);
  const groups = new Map<number, Record<string, unknown>[]>();
  const names = new Map<number, string>();
  const captions = new Map<number, string>();
  try {
    const [characters] = db.exec(
      'SELECT Bytes FROM ScenarioCharacterNameDBSchema',
    );
    for (const [blob] of characters.values) {
      const row = decodeRow(
        blob as Uint8Array,
        'ScenarioCharacterNameExcel',
        schema,
      );
      if (
        typeof row.CharacterName === 'number' &&
        typeof row.NameKR === 'string'
      )
        names.set(row.CharacterName, row.NameKR);
    }
    const [clips] = db.exec(
      'SELECT Key, Bytes FROM LocalizeDBSchema WHERE Key IN (' +
        ids.join(',') +
        ')',
    );
    for (const [key, blob] of clips?.values ?? []) {
      const { Kr } = decodeRow(blob as Uint8Array, 'LocalizeExcel', schema);
      if (typeof Kr === 'string' && Kr.trim()) captions.set(Number(key), Kr);
    }
    const stmt = db.prepare(
      'SELECT GroupId, Bytes FROM ScenarioScriptDBSchema ORDER BY rowid',
    );
    try {
      let count = 0;
      while (stmt.step()) {
        if (++count % 4096 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          signal?.throwIfAborted();
        }
        const [id, blob] = stmt.get();
        const row = decodeRow(
          blob as Uint8Array,
          'ScenarioScriptExcel',
          schema,
        );
        if (typeof id !== 'number' || id !== row.GroupId)
          throw Error('Invalid mainland Blue Archive group.');
        let rows = groups.get(id);
        if (!rows) {
          rows = [];
          groups.set(id, rows);
        }
        rows.push(row);
      }
    } finally {
      stmt.free();
    }
    return { groups, names, captions: ids.map((id) => captions.get(id) ?? '') };
  } finally {
    db.close();
  }
}

type Database = Awaited<ReturnType<typeof readChineseDatabase>>;
export function needsChinese(
  recipe?: DynamicRecipeRecord,
): recipe is BaLiveRecipe {
  return (
    (recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local') &&
    recipe.region === 'jp' &&
    !!recipe.cachedSource &&
    !recipe.cachedSource.chinese &&
    recipe.chineseChecked !== snapshot.version
  );
}

export async function attachJapanChinese(
  episodes: Episode[],
  recipes: Record<string, DynamicRecipeRecord>,
  db: Database,
  signal?: AbortSignal,
) {
  let start = performance.now();
  for (const ep of episodes) {
    const jp = recipes[ep.id];
    if (!needsChinese(jp) || !jp.cachedSource) continue;
    let rows = db.groups.get(jp.group);
    const part = ep.content?.continuation;
    if (part) {
      const second = db.groups.get(part.group);
      rows =
        rows?.length === part.offset &&
        second?.length &&
        second.every((row) => row.GroupId === part.group)
          ? mergeEventRows(rows, second)
          : undefined;
    }
    const chinese = rows && matchBaChinese(jp.cachedSource, rows, db.names);
    if (chinese) {
      if (
        rows?.some(
          (row) => baTimeline(String(row.ScriptKr)) === captionTimeline,
        ) &&
        db.captions.length === captionKeys.length &&
        db.captions.every(Boolean)
      )
        chinese.captions = db.captions;
      ep.textLocales = jp.englishVerified
        ? ['ja', 'en', 'zh-CN']
        : ['ja', 'zh-CN'];
    }
    recipes[ep.id] = {
      ...jp,
      chineseChecked: snapshot.version,
      cachedSource: chinese ? { ...jp.cachedSource, chinese } : jp.cachedSource,
    };
    if (performance.now() - start > 25) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      start = performance.now();
    }
  }
}
