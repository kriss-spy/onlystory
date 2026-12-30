import schema from '../../../scripts/ba-jp-schema-1.73.json' with { type: 'json' };
import globalSchema from '../../../scripts/ba-gl-schema-1.93.json' with { type: 'json' };

const cacheName = 'onlystory.ba-source.v1';
export const baDatabaseSchema = (config) => {
  if (config?.schemaObject && typeof config.schemaObject === 'object')
    return config.schemaObject;
  if (!config?.schema || config.schema === 'jp-1.73') return schema;
  if (config.schema === 'gl-1.93') return globalSchema;
  throw Error('Unknown pinned BA database schema');
};
const prefix = (config) => {
  const selected = baDatabaseSchema(config);
  const dbKey = selected.databaseSha256 || selected.gameVersion || 'custom';
  const snapKey = selected.schemaSnapshot || 'custom';
  return `/__onlystory/ba-source-v1/${dbKey}/${snapKey}/`;
};

const digest = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');

async function verifiedBytes(response) {
  if (!response) return null;
  const bytes = await response.arrayBuffer();
  return (await digest(bytes)) === response.headers.get('X-Onlystory-SHA256')
    ? bytes
    : null;
}

const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));

export async function cachedDatabaseChapter(group, config) {
  const cache = await caches.open(cacheName);
  const base = prefix(config);
  const [source, names] = await Promise.all([
    cache.match(base + group),
    cache.match(base + 'characters'),
  ]);
  if (!source || !names) return null;
  const sourceBytes = await verifiedBytes(source);
  if (!sourceBytes) return null;
  const namesBytes = await verifiedBytes(names);
  if (!namesBytes) return null;
  return { source: decode(sourceBytes), names: decode(namesBytes) };
}

async function checkCharacters(cache, base, signal) {
  const bytes = await verifiedBytes(await cache.match(base + 'characters'));
  signal.throwIfAborted();
  if (!bytes) return false;
  decode(bytes);
  return true;
}

export async function hasCachedDatabaseChapter(group, config, estimate) {
  if (!estimate) return !!(await cachedDatabaseChapter(group, config));
  const { signal } = estimate;
  signal.throwIfAborted();
  const cache = await caches.open(cacheName);
  const base = prefix(config);
  const sourceBytes = await verifiedBytes(await cache.match(base + group));
  signal.throwIfAborted();
  if (!sourceBytes) return false;

  // Share only the boolean check, never the character rows or their bytes.
  const checks = (estimate.characterChecks ??= new Map());
  if (!checks.has(base)) checks.set(base, checkCharacters(cache, base, signal));
  if (!(await checks.get(base))) return false;
  decode(sourceBytes);
  return true;
}

export async function cacheDatabasePart(id, value, config) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await digest(bytes);
  await (
    await caches.open(cacheName)
  ).put(
    prefix(config) + id,
    new Response(bytes, {
      headers: {
        'Content-Type': 'application/json',
        'X-Onlystory-SHA256': hash,
      },
    }),
  );
}
