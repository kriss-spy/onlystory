import { openMediaCache } from './media-cache.mjs';
import type { AppData } from './model';
import { installationFiles } from './downloads/pjsk-inventory';
import { canonicalMediaPath, responseBytes } from './media-storage';
import { withMediaLock } from './media-lock';

export const REMOVAL_RETENTION_MS = 30_000;
const prefix = '/__onlystory/removals/';
// Outside the journal prefix so older tabs can still read all real journals.
const pendingKey = '/__onlystory/removals-pending';
let needsScan = true; // Discover pre-marker journals once per window.

/** Older windows persist the removal but don't write a pending marker. */
export function requestRemovalScan() {
  needsScan = true;
}

interface Removal {
  version: 1;
  expires: number;
  files: string[];
}
export interface ReclamationReport {
  files: string[];
  bytes: number;
  blocked: boolean;
  nextExpiry?: number;
}

/** Undo preserves installs completed since removal and restores the old languages. */
export function restoreRemovedInstallations(
  current: AppData,
  snapshot: AppData,
  ids: string[],
): AppData {
  const installed = { ...current.installed },
    installations = { ...current.installations };
  for (const id of ids) {
    if (!snapshot.installed[id]) continue;
    installed[id] = true;
    const original = snapshot.installations?.[id];
    const newer = current.installed[id]
      ? current.installations?.[id]
      : undefined;
    if (original)
      installations[id] = {
        files: [...new Set([...original.files, ...(newer?.files ?? [])])],
        voices: [...new Set([...original.voices, ...(newer?.voices ?? [])])],
        ...(original.variants && (!newer || newer.variants)
          ? {
              variants: [
                ...new Set([...original.variants, ...(newer?.variants ?? [])]),
              ],
            }
          : {}),
      };
  }
  return { ...current, installed, installations };
}

/** Persist the candidate inventory before starting the Undo clock. */
export async function retainRemovedMedia(
  cache: Cache,
  data: AppData,
  ids: string[],
  now?: number,
) {
  const files = new Set<string>();
  for (const id of ids) {
    const installation = data.installations?.[id];
    if (!data.installed[id] || !installation) continue;
    for (const url of await installationFiles(cache, id, installation.files))
      files.add(url);
  }
  const key = `${prefix}${crypto.randomUUID()}.json`;
  // The caller holds the shared library lock through both writes. A crash
  // between them leaves only a harmless extra scan, never a hidden journal.
  if (globalThis.navigator?.locks)
    await cache.put(pendingKey, new Response(null));
  await cache.put(
    key,
    new Response(
      JSON.stringify({
        version: 1,
        expires: (now ?? Date.now()) + REMOVAL_RETENTION_MS,
        files: [...files],
      } satisfies Removal),
      {
        headers: { 'Content-Type': 'application/json' },
      },
    ),
  );
  return key;
}

async function readRemoval(
  cache: Cache,
  key: RequestInfo,
): Promise<Removal | undefined> {
  const response = await cache.match(key);
  const removal = await response?.json();
  if (
    removal?.version === 1 &&
    Array.isArray(removal.files) &&
    Number.isFinite(removal.expires)
  )
    return removal;
}

/** Call under the exclusive lock. An expired journal may already be partially reclaimed. */
export async function cancelRemoval(cache: Cache, key: string) {
  const removal = await readRemoval(cache, key).catch(() => undefined);
  if (!removal || removal.expires <= Date.now()) return false;
  return cache.delete(key).catch(() => false);
}

/** Only a removal journal authorizes reclamation. Unlisted cached files survive. */
export async function reclaimRemovedMedia(
  readData: () => AppData,
  { dryRun = true, now = Date.now() } = {},
): Promise<ReclamationReport> {
  return withMediaLock('onlystory:media-library', undefined, async () => {
    const cache = await openMediaCache();
    const empty = { files: [], bytes: 0, blocked: false };
    // Without Web Locks a writer could race clearing the marker. Always
    // enumerate in that case, and for explicit dry-run audits.
    const useMarker = !dryRun && !!globalThis.navigator?.locks;
    if (useMarker && !needsScan) {
      try {
        if (!(await cache.match(pendingKey))) return empty;
      } catch {
        // A failed lookup cannot prove the library is clean. Scan below.
      }
    }
    // Startup already needs the full list. Find the marker in that pass
    // and only parse URLs that could actually be journals.
    const markerUrl = new URL(pendingKey, location.href).href;
    let marked = false;
    const journals = (await cache.keys()).filter(({ url }) => {
      if (url === markerUrl) marked = true;
      return url.includes(prefix) && new URL(url).pathname.startsWith(prefix);
    });
    const markClean = async () => {
      if (!useMarker) return;
      // A stale marker costs another scan. Don't lose a completed report.
      if (marked) await cache.delete(pendingKey).catch(() => {});
      needsScan = false;
    };
    if (!journals.length) {
      await markClean();
      return empty;
    }
    needsScan = true;
    const expired: { key: Request; removal: Removal }[] = [];
    const pending: Removal[] = [];
    let blocked = false;
    let nextExpiry: number | undefined;
    for (const key of journals) {
      try {
        const removal = await readRemoval(cache, key);
        if (!removal) {
          blocked = true;
          continue;
        }
        if (removal.expires > now) {
          nextExpiry = Math.min(nextExpiry ?? Infinity, removal.expires);
          pending.push(removal);
        } else expired.push({ key, removal });
      } catch {
        blocked = true;
      }
    }
    // Only expired journals can authorize deletion. Keep scanning on each
    // pass, but defer dependency checks until expiry or an explicit audit.
    if (!dryRun && !expired.length) return { ...empty, blocked, nextExpiry };

    const data = readData();
    const retained = new Set<string>();
    for (const [id, installed] of Object.entries(data.installed)) {
      if (!installed) continue;
      const installation = data.installations?.[id];
      // A pre-inventory installation or missing nested inventory cannot prove
      // that an object is unreferenced. Retry after repair/removal of that item.
      if (!installation) {
        blocked = true;
        continue;
      }
      try {
        for (const url of await installationFiles(
          cache,
          id,
          installation.files,
        )) {
          if (url.includes('/installations/') && !(await cache.match(url)))
            blocked = true;
          retained.add(await canonicalMediaPath(cache, url));
        }
      } catch {
        blocked = true;
      }
    }
    for (const removal of pending) {
      try {
        for (const url of removal.files)
          retained.add(await canonicalMediaPath(cache, url));
      } catch {
        blocked = true;
      }
    }
    const candidates = new Set<string>();
    for (const { removal } of expired)
      for (const url of removal.files) {
        // Shell resources, covers and demo previews are outside removal's scope.
        if (
          typeof url !== 'string' ||
          !url.startsWith('/private/') ||
          /\/(covers|previews?)\//.test(url)
        )
          continue;
        const canonical = await canonicalMediaPath(cache, url);
        if (!retained.has(canonical)) {
          candidates.add(url);
          candidates.add(canonical);
        }
      }
    const report: ReclamationReport = {
      files: [],
      bytes: 0,
      blocked,
      nextExpiry,
    };
    if (blocked) return report;
    for (const url of candidates) {
      const response = await cache.match(url);
      if (!response) continue;
      report.files.push(url);
      report.bytes += await responseBytes(response);
    }
    if (!dryRun) {
      // Delete the journal last. An interrupted pass repeats safely on startup.
      for (const url of report.files) await cache.delete(url);
      for (const { key } of expired) await cache.delete(key);
      if (nextExpiry === undefined) await markClean();
    }
    return report;
  });
}
