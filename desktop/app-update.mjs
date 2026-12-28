// The renderer can choose a published tag, never a URL, executable or path.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import {
  access,
  copyFile,
  lstat,
  mkdtemp,
  readlink,
  rename,
  rm,
  symlink,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { compareVersions, parseVersion } from './release-version.mjs';

const repo = 'kriss-spy/onlystory';
const redirects = new Set([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export function updateKind(platform, arch, portable) {
  if (arch !== 'x64') return;
  if (platform === 'linux') return 'linux';
  if (platform === 'win32') return portable ? 'portable' : 'setup';
}

async function getAsset(url, signal) {
  const response = await fetch(url, { signal, redirect: 'manual' });
  if (response.ok) return response;
  if (![301, 302, 303, 307, 308].includes(response.status))
    throw Error('Release download failed.');
  const target = new URL(response.headers.get('location'));
  if (
    target.protocol !== 'https:' ||
    target.port ||
    target.username ||
    target.password ||
    !redirects.has(target.hostname)
  )
    throw Error('Unexpected release host.');
  return fetch(target, { signal, redirect: 'error' });
}

export async function downloadUpdate({
  tag,
  channel,
  current,
  kind,
  temp,
  signal,
  onProgress,
}) {
  if (
    typeof tag !== 'string' ||
    tag.length > 100 ||
    !['stable', 'prerelease'].includes(channel) ||
    !['setup', 'portable', 'linux'].includes(kind) ||
    compareVersions(tag, current) <= 0
  )
    throw Error('Invalid update request.');
  const version = tag.replace(/^v/, '');
  const meta = await fetch(
    `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    },
  );
  if (!meta.ok) throw Error('Could not verify the release.');
  const release = await meta.json();
  if (
    release.tag_name !== tag ||
    release.draft !== false ||
    release.published_at === null ||
    typeof release.prerelease !== 'boolean' ||
    (channel === 'stable' &&
      (release.prerelease || parseVersion(tag).prerelease.length))
  )
    throw Error('Unexpected release channel.');
  const suffix = {
    setup: 'Setup-x64.exe',
    portable: 'portable-x64.exe',
    linux: 'linux-x64.tar.gz',
  }[kind];
  const name = `Onlystory-${version}-${suffix}`;
  const asset = release.assets.find(
    (item) => item.name === name && item.state === 'uploaded',
  );
  if (
    !asset ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 1024 ** 3 ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
  )
    throw Error('No verifiable update package.');
  const directory = await mkdtemp(path.join(temp, 'onlystory-update-'));
  const file = path.join(directory, name);
  try {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]);
    const response = await getAsset(
      `https://github.com/${repo}/releases/download/${tag}/${name}`,
      timeout,
    );
    if (!response.ok || !response.body) throw Error('Release download failed.');
    let received = 0;
    let last = -1;
    const hash = createHash('sha256');
    await pipeline(
      response.body,
      async function* (input) {
        for await (const bytes of input) {
          received += bytes.length;
          if (received > asset.size) throw Error('Oversized update.');
          hash.update(bytes);
          const percent = Math.floor((received * 100) / asset.size);
          if (percent !== last) {
            last = percent;
            onProgress(percent);
          }
          yield bytes;
        }
      },
      createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      { signal: timeout },
    );
    if (
      received !== asset.size ||
      'sha256:' + hash.digest('hex') !== asset.digest
    )
      throw Error('Release checksum mismatch.');
    return { directory, file, kind, version, digest: asset.digest };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

// Only follow the running installation. A wrapper or a link to another build
// (including a development copy) belongs to the user.
async function updateLinuxLauncher(home, exe, next) {
  const bin = path.join(home, '.local', 'bin');
  const launcher = path.join(bin, 'onlystory');
  async function pointsToCurrentCopy() {
    try {
      return path.resolve(bin, await readlink(launcher)) === exe;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EINVAL'].includes(error.code)) return false;
      throw error;
    }
  }
  if (!(await pointsToCurrentCopy())) return;

  // Rename within the same directory so the launcher is never missing.
  const temporary = path.join(bin, '.onlystory-' + randomUUID());
  await symlink(next, temporary);
  try {
    if (!(await pointsToCurrentCopy()))
      throw Error('Onlystory launcher changed during update.');
    await rename(temporary, launcher);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// Preserve the previous portable copy and any user files placed beside it.
export async function prepareInstall(
  update,
  { exe, portableDir, home = homedir() },
) {
  const { file, kind, version, digest } = update;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if ('sha256:' + hash.digest('hex') !== digest)
    throw Error('Update changed on disk.');
  if (kind === 'setup') return file;
  if (kind === 'portable') {
    const destination = path.join(portableDir, path.basename(file));
    await copyFile(file, destination, constants.COPYFILE_EXCL);
    return destination;
  }
  const destination = await mkdtemp(
    path.join(
      path.dirname(path.dirname(exe)),
      `Onlystory-${version}-linux-x64-`,
    ),
  );
  try {
    await promisify(execFile)(
      '/usr/bin/tar',
      [
        '-xzf',
        file,
        '--no-same-owner',
        '--strip-components=1',
        '-C',
        destination,
      ],
      { timeout: 120000, env: { PATH: '/usr/bin:/bin' } },
    );
    const next = path.join(destination, 'onlystory-desktop');
    if (!(await lstat(next)).isFile())
      throw Error('Missing Onlystory executable.');
    await access(next, constants.X_OK);
    await updateLinuxLauncher(home, exe, next);
    return next;
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
