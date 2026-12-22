import { version } from '../desktop/package.json';
import { compareVersions, parseVersion } from '../desktop/release-version.mjs';

export type UpdateChannel = 'stable' | 'prerelease';
export const desktopVersion = version;
export const releasesUrl = 'https://github.com/kriss-spy/onlystory/releases';
const releasesApi = 'https://api.github.com/repos/kriss-spy/onlystory/releases';

function publishedRelease(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const release = value as Record<string, unknown>;
  const tag = release.tag_name;
  if (
    typeof tag !== 'string' ||
    (release.draft !== undefined && release.draft !== false) ||
    (release.prerelease !== undefined &&
      typeof release.prerelease !== 'boolean') ||
    release.published_at === null
  )
    return;
  let prerelease: boolean;
  try {
    prerelease =
      parseVersion(tag).prerelease.length > 0 || release.prerelease === true;
  } catch {
    // Unrelated or malformed tags must not hide valid releases in the list.
    return;
  }
  const assets: string[] = [];
  if (Array.isArray(release.assets)) {
    for (const asset of release.assets)
      if (asset?.state === 'uploaded' && typeof asset.name === 'string')
        assets.push(asset.name);
  }
  return {
    tag,
    version: tag.replace(/^v/, ''),
    prerelease,
    releaseUrl: releasesUrl + '/tag/' + encodeURIComponent(tag),
    assets,
  };
}

export async function checkDesktopUpdate(
  current = desktopVersion,
  channel: UpdateChannel = 'stable',
) {
  const includePreviews = channel === 'prerelease';
  const signal = AbortSignal.timeout(10_000);
  let latest: ReturnType<typeof publishedRelease>;
  // GitHub lists releases by date. A stable hotfix can appear ahead of a
  // higher preview, so compare versions across pages on the preview channel.
  for (let page = 1; ; page++) {
    const path = includePreviews
      ? '?per_page=100' + (page > 1 ? '&page=' + page : '')
      : '/latest';
    const response = await fetch(releasesApi + path, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok) throw Error('GitHub release check failed');
    const body: unknown = await response.json();
    const releases = includePreviews ? body : [body];
    if (!Array.isArray(releases)) throw Error('Expected a release list');
    for (const item of releases) {
      const candidate = publishedRelease(item);
      if (!candidate || (candidate.prerelease && !includePreviews)) continue;
      if (!latest || compareVersions(candidate.tag, latest.tag) > 0)
        latest = candidate;
    }
    // Only use the relation as a signal. Never follow a response-supplied URL.
    if (
      !includePreviews ||
      !/rel="next"/.test(response.headers.get('link') ?? '')
    )
      break;
  }
  if (!latest) throw Error('No published release for this channel');
  return {
    ...latest,
    available: compareVersions(latest.tag, current) > 0,
  };
}
