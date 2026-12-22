import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  downloadUpdate,
  prepareInstall,
  updateKind,
} from '../desktop/app-update.mjs';

const version = '0.4.0-pre.10';
const tag = 'v' + version;
const repo = 'kriss-spy/onlystory';
const metadata = `https://api.github.com/repos/${repo}/releases/tags/${tag}`;
const cdn = 'https://release-assets.githubusercontent.com/asset?test=1';

async function fixture(
  t,
  kind = 'portable',
  bytes = Buffer.from('test package'),
) {
  const temp = await mkdtemp(path.join(tmpdir(), 'onlystory updater '));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const suffix = {
    setup: 'Setup-x64.exe',
    portable: 'portable-x64.exe',
    linux: 'linux-x64.tar.gz',
  };
  const name = `Onlystory-${version}-${suffix[kind]}`;
  const asset = {
    name,
    state: 'uploaded',
    size: bytes.length,
    digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    browser_download_url: 'https://invalid.example/ignore',
  };
  const release = {
    tag_name: tag,
    draft: false,
    prerelease: true,
    assets: [asset],
  };
  const controller = new AbortController();
  const progress = [];
  const options = {
    tag,
    current: '0.4.0-pre.9',
    channel: 'prerelease',
    kind,
    temp,
    signal: controller.signal,
    onProgress: (n) => progress.push(n),
  };
  const requests = [];
  const server = { redirect: cdn, body: bytes };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(String(url));
    if (String(url) === metadata) {
      assert.equal(init.redirect, 'error');
      return Response.json(release);
    }
    if (
      String(url) ===
      `https://github.com/${repo}/releases/download/${tag}/${name}`
    ) {
      assert.equal(init.redirect, 'manual');
      return Response.redirect(server.redirect);
    }
    assert.equal(String(url), cdn);
    assert.equal(init.redirect, 'error');
    return new Response(server.body);
  });
  return {
    temp,
    asset,
    release,
    controller,
    progress,
    options,
    requests,
    server,
  };
}

test('chooses the matching x64 package or leaves installation manual', () => {
  assert.equal(updateKind('linux', 'x64'), 'linux');
  assert.equal(updateKind('win32', 'x64', true), 'portable');
  assert.equal(updateKind('win32', 'x64', false), 'setup');
  assert.equal(updateKind('linux', 'arm64'), undefined);
  assert.equal(updateKind('darwin', 'x64'), undefined);
});

test('rejects stale, older or malformed targets before contacting GitHub', async (t) => {
  const { options, requests } = await fixture(t);
  for (const invalid of [
    options.current,
    'v0.4.0-pre.8',
    'v0.3.1',
    '../v99.0.0',
  ]) {
    await assert.rejects(downloadUpdate({ ...options, tag: invalid }));
  }
  assert.deepEqual(requests, []);
});

test('checks the published tag, channel and exact asset before downloading', async (t) => {
  const { options, release, asset, requests } = await fixture(t);
  const stable = { ...options, channel: 'stable' };
  await assert.rejects(downloadUpdate(stable), /channel/i);
  release.prerelease = false;
  await assert.rejects(downloadUpdate(stable), /channel/i);
  release.draft = true;
  await assert.rejects(downloadUpdate(options), /channel/i);
  release.draft = false;
  release.published_at = null;
  await assert.rejects(downloadUpdate(options), /channel/i);
  delete release.published_at;
  release.tag_name = 'v9.0.0';
  await assert.rejects(downloadUpdate(options), /channel/i);
  release.tag_name = tag;
  for (const change of [
    { name: 'other.exe' },
    { state: 'pending' },
    { digest: null },
    { size: 0 },
    { size: 2 ** 31 },
  ]) {
    release.assets = [{ ...asset, ...change }];
    await assert.rejects(downloadUpdate(options), /package/i);
  }
  assert.ok(requests.every((url) => url === metadata));
});

test('rejects redirects outside the trusted HTTPS asset hosts', async (t) => {
  const { options, server, temp } = await fixture(t);
  for (const url of [
    'http://release-assets.githubusercontent.com/file',
    'https://release-assets.githubusercontent.com.invalid.example/file',
    'https://user@objects.githubusercontent.com/file',
    'https://objects.githubusercontent.com:8080/file',
  ]) {
    server.redirect = url;
    await assert.rejects(downloadUpdate(options), /release host/i);
  }
  assert.deepEqual(await readdir(temp), []);
});

test('removes corrupt, truncated and oversized downloads', async (t) => {
  const { options, asset, server, temp } = await fixture(t);
  for (const difference of [0, -1, 1]) {
    server.body = Buffer.alloc(asset.size + difference);
    await assert.rejects(downloadUpdate(options), /checksum|oversized/i);
    assert.deepEqual(await readdir(temp), []);
  }
});

test('cancellation during transfer removes the partial package', async (t) => {
  const { options, controller, progress, server, temp } = await fixture(t);
  const bytes = server.body;
  server.body = new ReadableStream({
    start(stream) {
      stream.enqueue(bytes.subarray(0, 6));
      stream.enqueue(bytes.subarray(6));
      stream.close();
    },
  });
  await assert.rejects(
    downloadUpdate({
      ...options,
      onProgress(percent) {
        progress.push(percent);
        controller.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.equal(progress[0], 50);
  assert.deepEqual(await readdir(temp), []);
});

test('rechecks the setup executable on disk before handing off to the installer', async (t) => {
  const { options, progress, server, asset } = await fixture(t, 'setup');
  const update = await downloadUpdate(options);
  assert.equal(path.basename(update.file), asset.name);
  assert.equal(progress.at(-1), 100);
  assert.deepEqual(await readFile(update.file), server.body);
  assert.equal(await prepareInstall(update, {}), update.file);
  await writeFile(update.file, 'modified');
  await assert.rejects(prepareInstall(update, {}), /changed on disk/i);
});

test('portable update copies beside the original and refuses to overwrite existing files', async (t) => {
  const { options, temp, asset, server } = await fixture(t);
  const update = await downloadUpdate(options);
  const original = path.join(temp, 'Onlystory.exe');
  await writeFile(original, 'previous');
  const next = await prepareInstall(update, { portableDir: temp });
  assert.equal(next, path.join(temp, asset.name));
  assert.deepEqual(await readFile(next), server.body);
  await writeFile(next, 'existing');
  await assert.rejects(prepareInstall(update, { portableDir: temp }), {
    code: 'EEXIST',
  });
  assert.equal(await readFile(next, 'utf8'), 'existing');
  assert.equal(await readFile(original, 'utf8'), 'previous');
});

test(
  'Linux extracts a verified archive beside the old application and cleans invalid extractions',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'onlystory linux '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const previous = path.join(root, 'previous');
    await mkdir(previous);
    const exe = path.join(previous, 'onlystory-desktop');
    await writeFile(exe, 'previous executable');
    const folder = 'Onlystory-' + version + '-linux-x64';
    const source = path.join(root, folder);
    await mkdir(source);
    const archive = () =>
      execFileSync('/usr/bin/tar', ['-czf', '-', '-C', root, folder]);
    const { options, server, asset } = await fixture(t, 'linux', archive());
    const invalid = await downloadUpdate(options);
    const before = await readdir(root);
    await assert.rejects(prepareInstall(invalid, { exe }));
    assert.deepEqual(await readdir(root), before);
    await writeFile(path.join(source, 'onlystory-desktop'), 'candidate', {
      mode: 0o755,
    });
    server.body = archive();
    asset.digest =
      'sha256:' + createHash('sha256').update(server.body).digest('hex');
    asset.size = server.body.length;
    const next = await prepareInstall(await downloadUpdate(options), { exe });
    assert.equal(path.dirname(path.dirname(next)), root);
    assert.notEqual(path.dirname(next), source);
    assert.equal(await readFile(next, 'utf8'), 'candidate');
    assert.equal(await readFile(exe, 'utf8'), 'previous executable');
  },
);
