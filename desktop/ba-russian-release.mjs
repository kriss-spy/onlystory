// The pack has its own major-version channel. Never follow URLs from
// release notes or let a translation tag participate in app updates.
import spec from './ba-russian.json' with { type: 'json' };

export const maxRussianBytes = 4 * 1024 * 1024;
export const validRussianVersion = (v) =>
  typeof v === 'string' && /^1\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(v);

export async function russianReleases() {
  const response = await fetch(
    'https://api.github.com/repos/kriss-spy/onlystory/releases/tags/' +
      spec.tag,
    {
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) throw Error('Cannot check Russian translation releases');
  const release = await response.json();
  if (
    release.tag_name !== spec.tag ||
    release.draft !== false ||
    release.prerelease !== false ||
    !release.published_at ||
    !Array.isArray(release.assets)
  )
    throw Error('Unexpected Russian translation release');
  const packs = [spec];
  for (const asset of release.assets) {
    const version = /^Onlystory-BA-ru-(.+)\.zip$/.exec(asset.name)?.[1];
    if (
      !validRussianVersion(version) ||
      version === spec.version ||
      asset.state !== 'uploaded' ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      asset.size > maxRussianBytes ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
    )
      continue;
    packs.push({
      version,
      bytes: asset.size,
      sha256: asset.digest.slice(7),
      url: new URL(asset.name, spec.url).href,
    });
  }
  return packs;
}
