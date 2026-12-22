// GitHub tags may have a leading v. Build metadata never affects precedence.
export function parseVersion(input) {
  const match =
    typeof input === 'string' &&
    /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      input,
    );
  if (!match) throw Error('Unexpected release version');
  const parts = match.slice(1, 4);
  const prerelease = match[4]?.split('.') ?? [];
  if ([...parts, ...prerelease].some((id) => /^0\d+$/.test(id)))
    throw Error('Unexpected leading zero in release version');
  return { parts, prerelease };
}

function compareIdentifiers(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX !== numericY) return numericX ? -1 : 1;
    // Comparing decimal lengths first also works beyond Number.MAX_SAFE_INTEGER.
    if (numericX && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const difference = compareIdentifiers(left.parts, right.parts);
  if (difference) return difference;
  const x = left.prerelease;
  const y = right.prerelease;
  if (!x.length || !y.length) return Number(!x.length) - Number(!y.length);
  return compareIdentifiers(x, y);
}
