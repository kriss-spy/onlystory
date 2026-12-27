import { matchMedia } from '../media-storage';

// Mutable revisions, queries and inventory JSON always use normal matching.
const assetPath =
  /^\/private\/pjsk\/(?:assets|remote)\/[a-f0-9]{64}(?:\.[a-z0-9]+)*$/;

const maxSnapshotKeys = 65_536;

export async function missingPjskInstallations(
  cache: Cache,
  chapters: Map<string, string[]>,
  active: () => boolean,
) {
  const missing: string[] = [];
  const checked = new Map<string, boolean | undefined>();
  for (const files of chapters.values()) {
    if (!active()) return missing;
    for (const path of files)
      if (assetPath.test(path)) checked.set(path, undefined);
  }

  // keys() enumerates all games. Only pay for it for large inventories.
  if (checked.size >= 1024 && checked.size <= maxSnapshotKeys) {
    try {
      const keys = await cache.keys();
      if (!active()) return missing;
      // There's no paged enumeration. Bound synchronous work on oversized results.
      if (keys.length <= Math.min(maxSnapshotKeys, checked.size * 8)) {
        const origin = location.origin;
        for (const request of keys) {
          if (!request.url.startsWith(origin + '/')) continue;
          const path = request.url.slice(origin.length);
          // A string lookup is a headerless GET. Identical requests satisfy
          // Vary, while header-bearing variants need a real match.
          if (
            checked.has(path) &&
            request.method === 'GET' &&
            request.headers.keys().next().done
          )
            checked.set(path, true);
        }
      }
    } catch {
      // Enumeration can fail even when individual lookups work.
    }
  }

  for (const [id, files] of chapters) {
    try {
      for (const path of files) {
        if (!active()) return missing;
        // A snapshot miss may be an alias or a concurrent write.
        if (checked.get(path) === undefined)
          checked.set(path, !!(await matchMedia(cache, path)));
        if (!checked.get(path)) {
          missing.push(id);
          break;
        }
      }
    } catch {
      missing.push(id);
    }
  }
  return missing;
}
