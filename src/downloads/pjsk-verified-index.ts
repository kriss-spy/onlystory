import type { PjskFile } from './pjsk-recipe';
import type { DownloadFile } from './pjsk-revisions';

const LEGACY_CACHE = 'onlystory.pjsk-verified.v1';
const INDEX_URL = '/__onlystory/pjsk-verified-index.v1.json';
const DATABASE = 'onlystory.pjsk-verified';
const REVISION_PREFIX = 'revision:';
const EXTENSION = /\.(mp3|png|webp|mp4)$/;

interface VerifiedStore {
  entries: Map<string, string | null>;
  dirty: Map<string, string | null>;
}

let stores = new WeakMap<Cache, VerifiedStore>();

export function pjskFileSignature(
  file: Pick<PjskFile, 'bytes' | 'sha256' | 'md5'>,
) {
  return `${file.bytes}:${file.sha256 ?? ''}:${file.md5 ?? ''}`;
}

function getStore(cache: Cache): VerifiedStore {
  let store = stores.get(cache);
  if (!store) {
    store = { entries: new Map(), dirty: new Map() };
    stores.set(cache, store);
  }
  return store;
}

// Older releases stored both signatures and revision pointers in one response.
// Leave it read-only and share the parse across chapter handles without copying
// the entire library into IndexedDB.
let legacy: Promise<Record<string, unknown> | undefined> | undefined;
async function legacyEntries() {
  if (!(await caches.has(LEGACY_CACHE))) return;
  return (legacy ??= (async () => {
    const response = await caches.match(INDEX_URL, { cacheName: LEGACY_CACHE });
    const index = await response?.json();
    if (index?.version === 1) return index.entries;
  })());
}

async function transaction<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => T,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('entries');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('Index blocked'));
    };
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('entries', mode);
      tx.onabort = () => reject(tx.error);
      try {
        const result = work(tx.objectStore('entries'));
        tx.oncomplete = () => resolve(result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

function readHints(keys: string[]) {
  return transaction('readonly', (store) => {
    const requests = new Map<string, IDBRequest>();
    const revisions: string[] = [];
    for (const key of keys) {
      if (key.startsWith(REVISION_PREFIX)) revisions.push(key);
      else requests.set(key, store.get(key));
    }
    // Media URLs sort before revision keys. One probe saves a lookup per
    // clip when the library has never needed a replacement.
    if (revisions.length) {
      const first = store.getKey(IDBKeyRange.lowerBound(REVISION_PREFIX));
      first.onsuccess = () => {
        if (first.result !== undefined) {
          for (const key of revisions) requests.set(key, store.get(key));
        }
      };
    }
    return requests;
  });
}

export async function hydratePjskVerifiedIndex(
  cache: Cache,
  files: DownloadFile[],
): Promise<void> {
  const store = getStore(cache);
  const keys = new Set<string>();
  for (const { url, alternate } of files) {
    keys.add(url);
    if (alternate) keys.add(alternate.url);
    else if (EXTENSION.test(url)) keys.add(REVISION_PREFIX + url);
  }
  const legacyIndex = legacyEntries().catch(() => undefined);

  async function load(urls: Set<string>) {
    const missing = [...urls].filter((key) => !store.entries.has(key));
    if (!missing.length) return;
    const [old, reads] = await Promise.all([
      legacyIndex,
      readHints(missing).catch(() => undefined),
    ]);
    for (const key of missing) {
      if (store.entries.has(key)) continue;
      // A failed read may hide an invalidation. Legacy pointers can still
      // locate replacements, but verify their bytes like any other miss.
      if (!reads && !key.startsWith(REVISION_PREFIX)) continue;
      const saved: unknown = reads?.get(key)?.result;
      // A null entry explicitly invalidates a legacy signature.
      const value = saved === undefined ? old?.[key] : saved;
      if (typeof value === 'string') store.entries.set(key, value);
    }
  }

  await load(keys);
  const targets = new Set<string>();
  for (const file of files) {
    const current = !file.alternate && pjskRevision(cache, file);
    if (current) targets.add(current.url);
  }
  await load(targets);
}

export async function isCachedPjskFileValid(
  cache: Cache,
  file: PjskFile,
  verifyBytes: (
    bytes: Uint8Array<ArrayBuffer>,
    file: PjskFile,
  ) => Promise<boolean>,
): Promise<boolean> {
  const cached = await cache.match(file.url);
  const store = getStore(cache);
  if (!cached) {
    invalidateVerifiedPjskFile(cache, file.url);
    return false;
  }
  const expectedSig = pjskFileSignature(file);
  const lengthHeader = cached.headers?.get?.('content-length');
  if (
    store.entries.get(file.url) === expectedSig &&
    lengthHeader !== null &&
    lengthHeader !== undefined &&
    Number(lengthHeader) === file.bytes
  ) {
    return true;
  }
  const bytes = new Uint8Array(await cached.arrayBuffer());
  const ok = await verifyBytes(bytes, file);
  if (ok) recordVerifiedPjskFile(cache, file);
  else invalidateVerifiedPjskFile(cache, file.url);
  return ok;
}

function record(cache: Cache, key: string, value: string | null) {
  const store = getStore(cache);
  if (store.entries.get(key) !== value) {
    store.entries.set(key, value);
    store.dirty.set(key, value);
  }
}

export function recordVerifiedPjskFile(cache: Cache, file: PjskFile) {
  record(cache, file.url, pjskFileSignature(file));
}

export function invalidateVerifiedPjskFile(cache: Cache, url: string) {
  if (stores.get(cache)?.entries.get(url)) record(cache, url, null);
}

export async function flushPjskVerifiedIndex(cache: Cache): Promise<void> {
  const store = stores.get(cache);
  if (!store?.dirty.size) return;
  // Only put changes made by this handle. Replaying hydrated rows would
  // overwrite newer revisions from another window.
  const changes = store.dirty;
  store.dirty = new Map();
  try {
    await transaction('readwrite', (s) => {
      for (const [key, value] of changes) s.put(value, key);
    });
  } catch {
    // Non-fatal: next session simply re-verifies any unpersisted entries.
  }
}

export async function clearPjskVerifiedIndex(cache?: Cache): Promise<void> {
  if (cache) stores.delete(cache);
  else stores = new WeakMap();
  legacy = undefined;
  await transaction('readwrite', (s) => s.clear()).catch(() => {});
  try {
    await caches.delete(LEGACY_CACHE);
  } catch {
    // Cache Storage may be unavailable independently of IndexedDB.
  }
}

// Keep the original cache key immutable. The index is only a hint for finding
// previously verified replacements on retry, including across browser restarts.
export function recordPjskRevision(
  cache: Cache,
  original: PjskFile,
  current: PjskFile,
) {
  record(cache, REVISION_PREFIX + original.url, pjskFileSignature(current));
}

export function pjskRevision(
  cache: Cache,
  original: PjskFile,
): PjskFile | undefined {
  const signature = getStore(cache).entries.get(REVISION_PREFIX + original.url);
  const extension = original.url.match(EXTENSION)?.[0];
  const parts = signature?.match(/^(\d+):([a-f0-9]{64}):$/);
  if (!parts || !extension) return;
  return {
    url: '/private/pjsk/assets/' + parts[2] + extension,
    bytes: Number(parts[1]),
    sha256: parts[2],
    sourceUrl: original.sourceUrl,
  };
}
