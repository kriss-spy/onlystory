import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { libraryMiddleware } from './library-server.mjs';
import { compressedRecipeMiddleware } from './compressed-recipes.mjs';
import { gzipSync } from 'node:zlib';
import cnSnapshot from '../desktop/cn-snapshot.json' with { type: 'json' };
import russian from '../desktop/ba-russian.json' with { type: 'json' };
import { downloadBaRussian } from '../desktop/ba-russian.cjs';

test('BA Russian download restricts release redirects and verifies the pinned ZIP', async (t) => {
  const request = globalThis.fetch;
  const server = createServer(libraryMiddleware('.', undefined));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const api = `http://127.0.0.1:${server.address().port}/api/ba/russian`;
  const headers = { 'X-Onlystory-Sync': '1' };
  const fetched = [];
  let location = 'https://example.org/file.zip';
  let body = new Uint8Array(russian.bytes);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    fetched.push(String(url));
    assert.equal(options.redirect, 'manual');
    if (url === russian.url) return Response.redirect(location, 302);
    return new Response(body);
  });
  assert.equal((await request(api)).status, 403);
  assert.equal(
    (
      await request(api, {
        headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' },
      })
    ).status,
    403,
  );
  assert.equal((await request(api, { headers, method: 'POST' })).status, 405);
  assert.equal(
    (await request(api + '?url=https://example.org', { headers })).status,
    400,
  );
  for (const query of [
    '?version=2.0.0',
    '?version=1.0.1&url=bad',
    '?version=1.0.1&version=1.0.0',
  ]) {
    assert.equal((await request(api + query, { headers })).status, 400);
  }
  assert.deepEqual(fetched, []);
  assert.equal((await request(api, { headers })).status, 502);
  assert.deepEqual(fetched, [russian.url]);
  location = 'https://release-assets.githubusercontent.com/asset?signature=1';
  await assert.rejects(downloadBaRussian(), /checksum mismatch/);
  assert.deepEqual(fetched.slice(1), [russian.url, location]);
  body = new Uint8Array(russian.bytes + 1);
  await assert.rejects(downloadBaRussian(), /exceeds the expected size/);
});

test('Russian updates resolve only verified compatible assets on the project release', async (t) => {
  const body = Buffer.from('sample');
  const asset = {
    name: 'Onlystory-BA-ru-1.1.0.zip',
    size: body.length,
    state: 'uploaded',
    digest: 'sha256:' + createHash('sha256').update(body).digest('hex'),
    browser_download_url: 'https://example.org/ignored.zip',
  };
  const channel = {
    tag_name: russian.tag,
    draft: false,
    prerelease: false,
    published_at: '2026-12-29',
    assets: [asset],
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (
      url ===
      'https://api.github.com/repos/kriss-spy/onlystory/releases/tags/' +
        russian.tag
    )
      return Response.json(channel);
    assert.equal(
      url,
      'https://github.com/kriss-spy/onlystory/releases/download/ba-ru-v1/Onlystory-BA-ru-1.1.0.zip',
    );
    return new Response(body);
  });
  assert.deepEqual(
    await downloadBaRussian(undefined, '1.1.0'),
    new Uint8Array(body),
  );
  await assert.rejects(downloadBaRussian(undefined, '1.1.1'), /Unknown/);
  await assert.rejects(downloadBaRussian(undefined, '1.1.0\/evil'), /Invalid/);
  asset.digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(downloadBaRussian(undefined, '1.1.0'), /checksum/);
  asset.digest = '';
  await assert.rejects(downloadBaRussian(undefined, '1.1.0'), /Unknown/);
  channel.draft = true;
  await assert.rejects(downloadBaRussian(undefined, '1.1.0'), /Unexpected/);
});

test('development recipe responses preserve compressed integrity bytes without HTTP auto-decompression', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'onlystory-recipes-'));
  const directory = resolve(root, 'src/downloads/pjsk-recipes');
  mkdirSync(directory, { recursive: true });
  const compressed = gzipSync('{"recipe":"pinned"}');
  writeFileSync(resolve(directory, 'story.json.gz'), compressed);
  const middleware = compressedRecipeMiddleware(root);
  const server = createServer((request, response) =>
    middleware(request, response, () => response.writeHead(418).end()),
  );
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${server.address().port}/src/downloads/pjsk-recipes/story.json.gz`;
    const response = await fetch(url);
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(response.headers.get('content-type'), 'application/gzip');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), compressed);
    assert.equal((await fetch(url + '?url')).status, 418);
    assert.equal((await fetch(url + '?import')).status, 418);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  }
});

test('serves aliases, media ranges, HEAD and missing-media errors', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'onlystory-server-'));
  const server = createServer(libraryMiddleware(root, root));
  try {
    mkdirSync(resolve(root, 'private/shared'), { recursive: true });
    writeFileSync(resolve(root, 'private/shared/movie.mp4'), '0123456789');
    writeFileSync(
      resolve(root, 'private/shared/index.json'),
      JSON.stringify({
        aliases: { '/private/old.mp4': '/private/shared/movie.mp4' },
      }),
    );
    writeFileSync(resolve(root, 'index.html'), '<main>app</main>');
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    let response = await fetch(url + '/private/old.mp4', {
      headers: { Range: 'bytes=2-5' },
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await response.text(), '2345');
    response = await fetch(url + '/private/old.mp4', {
      headers: { Range: 'bytes=-3' },
    });
    assert.equal(await response.text(), '789');
    assert.equal(
      (
        await fetch(url + '/private/old.mp4', {
          headers: { Range: 'bytes=99-' },
        })
      ).status,
      416,
    );
    response = await fetch(url + '/private/old.mp4', { method: 'HEAD' });
    assert.equal(response.headers.get('content-length'), '10');
    assert.equal(await response.text(), '');
    assert.equal((await fetch(url + '/private/missing.mp4')).status, 404);
    response = await fetch(url + '/onlystory-local-library.json');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { version: 1, localLibrary: true });
    assert.match(await (await fetch(url + '/read/game/story')).text(), /app/);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  }
});

test('serves a separate PJSK library alongside the main media library', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'onlystory-supplement-'));
  const extra = resolve(root, 'separate');
  mkdirSync(resolve(extra, 'private/pjsk/assets'), { recursive: true });
  mkdirSync(resolve(root, 'private/gfl2'), { recursive: true });
  writeFileSync(resolve(extra, 'private/pjsk/assets/voice.mp3'), 'voice-bytes');
  writeFileSync(resolve(root, 'private/gfl2/bgm.ogg'), 'music-bytes');
  writeFileSync(resolve(root, 'index.html'), '<main>reader</main>');
  const server = createServer(libraryMiddleware(root, root, [extra]));
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${server.address().port}`;
    const voice = await fetch(url + '/private/pjsk/assets/voice.mp3');
    assert.equal(voice.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await voice.text(), 'voice-bytes');
    assert.equal(
      await (await fetch(url + '/private/gfl2/bgm.ogg')).text(),
      'music-bytes',
    );
    assert.equal((await fetch(url + '/private/pjsk/missing.mp3')).status, 404);
    const range = await fetch(url + '/private/pjsk/assets/voice.mp3', {
      headers: { Range: 'bytes=0-4' },
    });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), 'voice');
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  }
});

test('BA sync only serves verified databases from an approved, same-origin catalog request', async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'onlystory-ba-sync-'));
  const base = 'https://prod-clientpatch.bluearchiveyostar.com/r100';
  const db = base + '/TableBundles/ExcelDB.db';
  const file = resolve(root, 'ExcelDB.db');
  writeFileSync(file, 'test');
  const requested = [];
  const baDownloader = {
    async fetchAllowlisted(url) {
      requested.push(url);
      return {
        bytes: Buffer.from(
          JSON.stringify({ Table: { 'ExcelDB.db': { Size: 4, Crc: 42 } } }),
        ),
      };
    },
    async ensureCatalogAsset(spec) {
      assert.deepEqual(spec, { url: db, bytes: 4, crc: '42' });
      return { file, bytes: 4 };
    },
  };
  const server = createServer(
    libraryMiddleware(root, root, [], { baDownloader }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const api = `http://127.0.0.1:${server.address().port}/api/ba/`;
  const headers = { 'X-Onlystory-Sync': '1' };
  const get = (path) => fetch(api + path, { headers });
  assert.deepEqual(await (await fetch(api + 'capabilities.json')).json(), {
    blueArchiveSync: true,
  });
  const catalog =
    'catalog?url=' +
    encodeURIComponent(base + '/TableBundles/TableCatalog.json');
  const database = 'database?url=' + encodeURIComponent(db) + '&bytes=4&crc=';
  assert.equal((await get(database + '42')).status, 409);
  assert.equal((await fetch(api + catalog)).status, 403);
  assert.equal(
    (
      await fetch(api + catalog, {
        headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' },
      })
    ).status,
    403,
  );
  for (const url of [
    'https://localhost/TableBundles/TableCatalog.json',
    'https://attacker.example/TableBundles/TableCatalog.json',
    base + '/unrelated.json',
    base + '/TableBundles/ExcelDB.db',
    base + '/../TableBundles/TableCatalog.json',
  ]) {
    assert.equal(
      (await get('catalog?url=' + encodeURIComponent(url))).status,
      400,
    );
  }
  assert.deepEqual(requested, []);
  assert.equal((await get(catalog)).status, 200);
  assert.equal((await get(database + '43')).status, 409);
  const result = await get(database + '42');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(await result.text(), 'test');
  baDownloader.ensureCatalogAsset = async () => {
    throw Error('Catalog checksum mismatch');
  };
  assert.equal((await get(database + '42')).status, 502);
});

test('BA CN sync accepts only the bundled database pin without a catalog request', async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'onlystory-cn-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = resolve(root, 'ExcelDB.db');
  writeFileSync(file, 'test');
  const requests = [];
  const baDownloader = {
    async ensureCatalogAsset(spec) {
      requests.push(spec);
      return { file, bytes: 4 };
    },
  };
  const server = createServer(
    libraryMiddleware(root, root, [], { baDownloader }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const api = `http://127.0.0.1:${server.address().port}/api/ba/database?`;
  const { url, bytes, crc } = cnSnapshot;
  const database = (changes) =>
    api + new URLSearchParams({ url, bytes: String(bytes), crc, ...changes });
  const get = (changes) =>
    fetch(database(changes), { headers: { 'X-Onlystory-Sync': '1' } });
  assert.equal((await fetch(database())).status, 403);
  for (const changes of [
    { bytes: '4' },
    { crc: '42' },
    { url: url + '/other' },
  ])
    assert.equal((await get(changes)).status, 409);
  assert.deepEqual(requests, []);
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'test');
  assert.deepEqual(requests, [cnSnapshot]);
});

test('JP binary table metadata identifies ExcelDB and rejects incomplete entries', async () => {
  const { excelFromTableBytes } = await import('./ba-library-server.mjs');
  const name = Buffer.from('ExcelDB.db');
  const int = (n) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    return b;
  };
  const text = Buffer.concat([int(~name.length), int(name.length), name]);
  const data = Buffer.concat([
    Buffer.from([2]),
    int(1),
    text,
    Buffer.from([8]),
    text,
    int(4096),
    int(0),
    int(42),
    int(0),
    int(0),
    int(-1),
  ]);
  assert.deepEqual(excelFromTableBytes(data), {
    Name: 'ExcelDB.db',
    Size: 4096,
    Crc: 42,
  });
  assert.throws(() => excelFromTableBytes(data.subarray(0, -1)));
});

test('JP discovery follows client rotation and accepts only matching published Yostar catalogs', async (t) => {
  const { jpInfo, jpRelease, jpSnapshot } =
    await import('../src/downloads/ba/catalog-metadata.mjs');
  const { validateAllowlistedUrl } =
    await import('../desktop/source-downloader.cjs');
  const [major, minor] = jpRelease.split('.').map(Number);
  const nextRelease = `${major}.${minor + 1}`;
  const notice =
    'https://prod-noticeindex.bluearchiveyostar.com/prod/index.json';
  const mirror = 'https://ba.pokeguy.dev/com.YostarJP.BlueArchive/';
  const rotated =
    'https://yostar-serverinfo.bluearchiveyostar.com/r100_next_example.json';
  const root = 'https://prod-clientpatch.bluearchiveyostar.com/r100_patch';
  const live = { Name: nextRelease, AddressablesCatalogUrlRoot: root };
  const group = {
    Name: 'Prod-Audit',
    IsLivePublished: true,
    OverrideConnectionGroups: [live],
  };
  const responses = new Map([
    [notice, { LatestClientVersion: `${nextRelease}.123456` }],
    [mirror + 'version.txt', `${nextRelease}.123457\n`],
    [
      mirror + `${nextRelease}.123457/GameMainConfig.json`,
      { ServerInfoDataUrl: rotated },
    ],
    [rotated, { ConnectionGroups: [group] }],
  ]);
  const requests = [];
  const baDownloader = {
    async fetchAllowlisted(url) {
      validateAllowlistedUrl(url);
      requests.push(url);
      if (!responses.has(url)) throw Error('HTTP 403');
      const value = responses.get(url);
      return {
        bytes: Buffer.from(
          typeof value === 'string' ? value : JSON.stringify(value),
        ),
      };
    },
  };
  const server = createServer(
    libraryMiddleware('.', '.', [], { baDownloader }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const get = (url = jpInfo, suffix = '') =>
    fetch(
      `http://127.0.0.1:${server.address().port}/api/ba/catalog?url=${encodeURIComponent(url)}${suffix}`,
      { headers: { 'X-Onlystory-Sync': '1' } },
    );
  const check = async () => (await get()).json();
  assert.equal((await get(jpInfo, '&custom=1')).status, 502);
  assert.deepEqual(requests, [jpInfo]);
  assert.equal((await get(mirror + 'version.txt')).status, 400);
  assert.throws(() =>
    validateAllowlistedUrl(mirror + `${nextRelease}.123457/output.xapk`),
  );
  assert.throws(() => validateAllowlistedUrl(notice + '?extra=1'));
  const accepted = { resourceBaseUrl: root, version: `JP ${nextRelease}` };
  assert.deepEqual(await check(), accepted);
  live.Name = jpRelease;
  assert.deepEqual(await check(), jpSnapshot);
  live.Name = nextRelease;
  group.IsLivePublished = false;
  assert.deepEqual(await check(), jpSnapshot);
  group.IsLivePublished = true;
  live.AddressablesCatalogUrlRoot = 'https://attacker.example/r100_patch';
  assert.deepEqual(await check(), jpSnapshot);
  live.AddressablesCatalogUrlRoot = root;
  const config = responses.get(
    mirror + `${nextRelease}.123457/GameMainConfig.json`,
  );
  config.ServerInfoDataUrl =
    'https://yostar-serverinfo.bluearchiveyostar.com.attacker.example/r100.json';
  assert.deepEqual(await check(), jpSnapshot);
  assert.equal(requests.includes(config.ServerInfoDataUrl), false);
  config.ServerInfoDataUrl = rotated;
  responses.set(mirror + 'version.txt', `${jpRelease}.123457`);
  assert.deepEqual(await check(), jpSnapshot);
  responses.set(mirror + 'version.txt', `${nextRelease}.123457`);
  assert.deepEqual(await check(), accepted);
});

test('BA library server exposes validated SQLCipher key pointers for JP and GL only', async (t) => {
  const { validateAllowlistedUrl } =
    await import('../desktop/source-downloader.cjs');
  const keyHex = 'a'.repeat(64);
  let payload = keyHex + '\n';
  const baDownloader = {
    async fetchAllowlisted(url, options) {
      validateAllowlistedUrl(url);
      assert.equal(options?.maxBytes, 256);
      return { bytes: Buffer.from(payload) };
    },
  };
  const server = createServer(
    libraryMiddleware('.', '.', [], { baDownloader }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/ba/key`;
  assert.equal((await fetch(`${base}?region=jp`)).status, 403);
  assert.equal(
    (
      await fetch(`${base}?region=cn`, {
        headers: { 'X-Onlystory-Sync': '1' },
      })
    ).status,
    400,
  );
  const ok = await fetch(`${base}?region=jp`, {
    headers: { 'X-Onlystory-Sync': '1' },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { key: keyHex });
  payload = 'not-a-valid-key';
  const bad = await fetch(`${base}?region=gl`, {
    headers: { 'X-Onlystory-Sync': '1' },
  });
  assert.equal(bad.status, 502);
});
