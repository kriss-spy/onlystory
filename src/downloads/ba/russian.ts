import type { RussianPack, RussianRelease } from '../../playback/ba/russian';
import spec from '../../../desktop/ba-russian.json';
import {
  maxRussianBytes,
  russianReleases,
  validRussianVersion,
} from '../../../desktop/ba-russian-release.mjs';
import { compareVersions } from '../../../desktop/release-version.mjs';
import { sha256 } from './output-cache.mjs';

const cacheName = 'onlystory.ba-russian.v1';
const key = '/__onlystory/ba-russian.zip';
let active: RussianPack | undefined;
let opening: Promise<void> | undefined;
const listeners = new Set<() => void>();
export const russianPack = () => active;
export function subscribeRussian(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(pack?: RussianPack) {
  active = pack;
  for (const listener of listeners) listener();
}

export async function latestRussianRelease(): Promise<RussianRelease> {
  return (await russianReleases()).reduce((best, candidate) =>
    compareVersions(candidate.version, best.version) > 0 ? candidate : best,
  );
}

async function verify(bytes: Uint8Array<ArrayBuffer>, release: RussianRelease) {
  const { openRussianPack } = await import('../../playback/ba/russian');
  return openRussianPack(bytes, release);
}
export function restoreRussianPack() {
  return (opening ??= (async () => {
    try {
      const response = await caches.match(key, { cacheName });
      if (!response) return;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > maxRussianBytes) return;
      const version = response.headers.get('X-Pack-Version');
      // Older cache entries have no headers. Both original and 1.0.0
      // always use the built-in hashes, even without a network connection.
      const release =
        validRussianVersion(version) &&
        compareVersions(version, spec.version) > 0
          ? {
              version,
              bytes: bytes.length,
              sha256: response.headers.get('X-Pack-Sha256') ?? '',
            }
          : spec;
      publish(await verify(bytes, release));
    } catch {
      // Unavailable storage or a stale pack must not prevent ordinary reading.
    }
  })());
}

async function download(version: string) {
  const native = window.onlystoryDesktop?.downloadBaRussian;
  if (native) return native(version);
  const suffix =
    version === spec.version ? '' : '?version=' + encodeURIComponent(version);
  const response = await fetch('/api/ba/russian' + suffix, {
    headers: { 'X-Onlystory-Sync': '1' },
    cache: 'no-store',
  });
  if (!response.ok) throw Error('Translation download failed');
  return new Uint8Array(await response.arrayBuffer());
}

async function identifyImport(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<RussianRelease> {
  const digest = await sha256(bytes);
  if (digest === spec.original.sha256 || digest === spec.sha256) return spec;
  const release = (await russianReleases()).find(
    (asset) => asset.sha256 === digest,
  );
  if (!release) throw Error('Unknown translation ZIP');
  return release;
}

export async function installRussianPack(file?: File, update?: RussianRelease) {
  if (file && (file.size < 1024 || file.size > maxRussianBytes))
    throw Error('Unexpected translation size');
  await restoreRussianPack();
  const local = file && new Uint8Array(await file.arrayBuffer());
  const release = local
    ? await identifyImport(local)
    : (update ?? (await latestRussianRelease().catch(() => spec)));
  const bytes = local ?? (await download(release.version));
  const pack = await verify(bytes, release);
  if (!local && pack.version !== release.version)
    throw Error('Wrong translation version');
  // Keep the digest and bytes in one atomic cache replacement. An interrupted
  // update leaves both the installed pack and its offline verification intact.
  const cache = await caches.open(cacheName);
  await cache.put(
    key,
    new Response(bytes, {
      headers: {
        'X-Pack-Version': pack.version,
        'X-Pack-Sha256':
          pack.version === 'original' ? spec.original.sha256 : release.sha256,
      },
    }),
  );
  publish(pack);
}
export async function removeRussianPack() {
  await restoreRussianPack();
  await caches.delete(cacheName);
  publish();
}
