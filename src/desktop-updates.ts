import { version } from '../desktop/package.json';

export const desktopVersion = version;
export const releasesUrl =
  'https://github.com/kriss-spy/onlystory/releases/latest';

function versionParts(input: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(input);
  if (!match) throw Error('Unexpected release version');
  const parts = match.slice(1, 4).map(Number);
  if (!parts.every(Number.isSafeInteger)) throw Error('Invalid version number');
  return { parts, prerelease: !!match[4] };
}

export async function checkDesktopUpdate(current = desktopVersion) {
  const response = await fetch(
    'https://api.github.com/repos/kriss-spy/onlystory/releases/latest',
    {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) throw Error('GitHub release check failed');
  const release = await response.json();
  if (
    release.draft ||
    release.prerelease ||
    typeof release.tag_name !== 'string'
  )
    throw Error('Expected a published release');
  const latest = versionParts(release.tag_name);
  if (latest.prerelease) throw Error('Expected a stable tag');
  const installed = versionParts(current);
  const difference = latest.parts.findIndex((n, i) => n !== installed.parts[i]);
  return {
    version: release.tag_name.replace(/^v/, ''),
    available:
      difference < 0
        ? installed.prerelease
        : latest.parts[difference] > installed.parts[difference],
  };
}
