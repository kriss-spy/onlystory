// Local developer REPL. Open one verified catalog per session, so follow-up
// queries don't have to load and authenticate hundreds of MB again.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { start } from 'node:repl';
import { pathToFileURL } from 'node:url';
import {
  canDecryptDatabase,
  decodeRow,
  decryptDatabase,
  loadSqlJs,
} from '../src/downloads/ba/database.mjs';

export function snapshotQueries(db, schema) {
  db.run('PRAGMA query_only = ON');
  function rows(name, groupId) {
    const type = name + 'Excel';
    if (!/^[A-Za-z0-9_]+$/.test(name) || !Object.hasOwn(schema.types, type))
      throw Error(`Unknown BA table: ${name}`);
    const scripts = name === 'ScenarioScript';
    if (scripts && !Number.isSafeInteger(groupId))
      throw Error('Specify a numeric group ID for ScenarioScript');
    if (!scripts && groupId !== undefined)
      throw Error('Only ScenarioScript accepts a group ID');
    const query = `SELECT Bytes FROM "${name}DBSchema" ${scripts ? 'WHERE GroupId = ?' : ''} ORDER BY rowid`;
    const [result] = db.exec(query, scripts ? [groupId] : []);
    return (
      result?.values.map(([bytes]) => decodeRow(bytes, type, schema)) ?? []
    );
  }
  return { db, schema, rows, decodeRow };
}

export async function openBaSnapshot(region, cacheKey, sha256) {
  if (!['jp', 'gl'].includes(region) || ![1, 3].includes(arguments.length))
    throw Error(
      'Usage: node scripts/inspect-ba.mjs <jp|gl> [cache-key sha256]',
    );
  // Use the same bundled config as the reader, including snapshot fallbacks.
  const { runnerImport } = await import('vite');
  const { module: config } = await runnerImport(
    './src/downloads/ba-config.ts',
    {
      configFile: false,
    },
  );
  const schema = config.DEFAULT_BA_SCHEMAS[region];
  const digest = sha256 ?? schema.databaseSha256;
  const file = cacheKey ?? schema.databaseSha256;
  if (!/^[a-f0-9]{64}$/.test(file)) throw Error('Invalid BA cache key');
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid database SHA-256');
  const raw = readFileSync('.cache/ba-sync/dynamic/' + file);
  if (createHash('sha256').update(raw).digest('hex') !== digest)
    throw Error('Cached database SHA-256 mismatch');
  if (digest !== schema.databaseSha256)
    console.warn(
      `Unpinned database. Verify schema compatibility with ${schema.gameVersion}.`,
    );
  for (const key of config.BUNDLED_BA_DATABASE_KEYS[region]) {
    if (!(await canDecryptDatabase(raw, key))) continue;
    const SQL = await loadSqlJs();
    const db = new SQL.Database(await decryptDatabase(raw, key));
    return snapshotQueries(db, schema);
  }
  throw Error(`No bundled ${region} key matches this database`);
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const snapshot = await openBaSnapshot(...process.argv.slice(2));
  console.log(
    "Use rows('ScenarioScript', 11000), rows('ScenarioMode'), db, schema or decodeRow. Type .exit to close.",
  );
  const repl = start({ prompt: `ba-${process.argv[2]}> ` });
  Object.assign(repl.context, snapshot);
  repl.on('reset', (context) => Object.assign(context, snapshot));
  repl.on('exit', () => snapshot.db.close());
}
