import type { PjskFile } from './pjsk-recipe';
import { withMediaLock } from '../media-lock';

const VERIFIED_CACHE = 'onlystory.pjsk-verified.v1';
const INDEX_URL = '/__onlystory/pjsk-verified-index.v1.json';

interface VerifiedStore {
  entries: Map<string, string>;
  dirty: boolean;
  hydrated: boolean;
  hydrating?: Promise<void>;
}

const stores = new WeakMap<Cache, VerifiedStore>();

export function pjskFileSignature(
  file: Pick<PjskFile, 'bytes' | 'sha256' | 'md5'>,
) {
  return `${file.bytes}:${file.sha256 ?? ''}:${file.md5 ?? ''}`;
}

function getStore(cache: Cache): VerifiedStore {
  let store = stores.get(cache);
  if (!store) {
    store = { entries: new Map(), dirty: false, hydrated: false };
    stores.set(cache, store);
  }
  return store;
}

export async function hydratePjskVerifiedIndex(cache: Cache): Promise<void> {
  const store = getStore(cache);
  if (store.hydrated) return;
  if (store.hydrating) return store.hydrating;
  store.hydrating = (async () => {
    try {
      if (typeof caches === 'undefined' || !caches.open) return;
      const indexCache = await caches.open(VERIFIED_CACHE);
      const response = await indexCache.match(INDEX_URL);
      if (!response) return;
      const parsed = (await response.json()) as {
        version?: number;
        entries?: Record<string, string>;
      };
      if (
        parsed?.version !== 1 ||
        !parsed.entries ||
        typeof parsed.entries !== 'object'
      )
        return;
      for (const [url, sig] of Object.entries(parsed.entries)) {
        if (typeof sig === 'string' && !store.entries.has(url))
          store.entries.set(url, sig);
      }
    } catch {
      // Fall back cleanly to full hash verification if persistent index is unreadable.
    } finally {
      store.hydrated = true;
      store.hydrating = undefined;
    }
  })();
  return store.hydrating;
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
    if (store.entries.delete(file.url)) store.dirty = true;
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
  if (ok) {
    if (store.entries.get(file.url) !== expectedSig) {
      store.entries.set(file.url, expectedSig);
      store.dirty = true;
    }
    return true;
  }
  if (store.entries.delete(file.url)) store.dirty = true;
  return false;
}

export function recordVerifiedPjskFile(cache: Cache, file: PjskFile) {
  const store = getStore(cache);
  const sig = pjskFileSignature(file);
  if (store.entries.get(file.url) !== sig) {
    store.entries.set(file.url, sig);
    store.dirty = true;
  }
}

export function invalidateVerifiedPjskFile(cache: Cache, url: string) {
  const store = stores.get(cache);
  if (store?.entries.delete(url)) store.dirty = true;
}

export async function flushPjskVerifiedIndex(cache: Cache): Promise<void> {
  const store = stores.get(cache);
  if (!store?.dirty) return;
  store.dirty = false;
  if (typeof caches === 'undefined' || !caches.open) return;
  try {
    await withMediaLock(
      'onlystory:pjsk-verified-index',
      undefined,
      async () => {
        const indexCache = await caches.open(VERIFIED_CACHE);
        const merged: Record<string, string> = {};
        try {
          const existing = await indexCache.match(INDEX_URL);
          if (existing) {
            const parsed = (await existing.json()) as {
              version?: number;
              entries?: Record<string, string>;
            };
            if (parsed?.version === 1 && parsed.entries) {
              Object.assign(merged, parsed.entries);
            }
          }
        } catch {
          // Overwrite corrupt persisted index cleanly.
        }
        for (const [url, sig] of store.entries) merged[url] = sig;
        const body = JSON.stringify({ version: 1, entries: merged });
        await indexCache.put(
          INDEX_URL,
          new Response(body, {
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': String(new TextEncoder().encode(body).length),
            },
          }),
        );
      },
    );
  } catch {
    // Non-fatal: next session simply re-verifies any unpersisted entries.
  }
}

export async function clearPjskVerifiedIndex(cache?: Cache): Promise<void> {
  if (cache) stores.delete(cache);
  if (typeof caches !== 'undefined' && caches.delete) {
    await caches.delete(VERIFIED_CACHE).catch(() => {});
  }
}

// Keep the original cache key immutable. The index is only a hint for finding
// previously verified replacements on retry, including across browser restarts.
export function recordPjskRevision(
  cache: Cache,
  original: PjskFile,
  current: PjskFile,
) {
  const store = getStore(cache);
  store.entries.set('revision:' + original.url, pjskFileSignature(current));
  store.dirty = true;
}

export function pjskRevision(
  cache: Cache,
  original: PjskFile,
): PjskFile | undefined {
  const signature = getStore(cache).entries.get('revision:' + original.url);
  const extension = original.url.match(/\.(mp3|png|webp|mp4)$/)?.[0];
  const parts = signature?.match(/^(\d+):([a-f0-9]{64}):$/);
  if (!parts || !extension) return;
  return {
    url: '/private/pjsk/assets/' + parts[2] + extension,
    bytes: Number(parts[1]),
    sha256: parts[2],
    sourceUrl: original.sourceUrl,
  };
}
