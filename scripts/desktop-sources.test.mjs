import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createCipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  SourceDownloader,
  validateAllowlistedUrl,
  computeCrc32,
  activeBaJpMaintenance,
} from '../desktop/source-downloader.cjs';
import {
  extractBaCatalog,
  extractBaCatalogFromFile,
  scriptNameHash,
} from '../desktop/ba-database.cjs';
import glSchema from './ba-gl-schema-1.93.json' with { type: 'json' };
import jpSchema from './ba-jp-schema-1.73.json' with { type: 'json' };
import cnSnapshot from '../desktop/cn-snapshot.json' with { type: 'json' };
import Module from 'node:module';
import { MediaConverter } from '../desktop/media-converter.cjs';
import ffmpeg from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';

test('desktop source downloads verify bytes, share requests, reuse disk, reject corruption and cancel', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-source-test-'),
  );
  const originalFetch = globalThis.fetch;
  const body = new TextEncoder().encode('verified original source');
  const input = {
    id: 0,
    filename: 'original.bin',
    url: 'https://source.example/original',
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  const file = path.join(directory, input.sha256);
  try {
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return new Response(body);
    };
    const first = new SourceDownloader(directory, [input]);
    const [a, b] = await Promise.all([first.read(0), first.read(0)]);
    assert.deepEqual(a, body);
    assert.deepEqual(b, body);
    assert.equal(requests, 1);
    globalThis.fetch = async () => {
      throw Error('Offline');
    };
    assert.deepEqual(
      await new SourceDownloader(directory, [input]).read(0),
      body,
    );
    await fs.writeFile(file, new Uint8Array(body.length));
    globalThis.fetch = async () => new Response(new Uint8Array(body.length));
    await assert.rejects(
      new SourceDownloader(directory, [input]).read(0),
      /checksum mismatch/,
    );
    assert.ok(
      (await fs.readdir(directory)).every((name) => !name.endsWith('.part')),
    );
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    globalThis.fetch = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        started();
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Canceled', 'AbortError')),
          { once: true },
        );
      });
    const canceled = new SourceDownloader(directory, [input]);
    const pending = canceled.read(0);
    await ready;
    canceled.cancel();
    await assert.rejects(pending, /abort/i);
    await assert.rejects(canceled.read(-1), /Unknown original/);
  } finally {
    globalThis.fetch = originalFetch;
    if (
      !path
        .resolve(directory)
        .startsWith(
          path.resolve(os.tmpdir()) + path.sep + 'onlystory-source-test-',
        )
    )
      throw Error('Unexpected test directory');
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('native media conversion verifies recipe inputs, produces playable containers and reuses verified output', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-convert-test-'),
  );
  try {
    const video = path.join(directory, 'source.webm');
    const audio = path.join(directory, 'source.ogg');
    execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=32x32:r=10',
        '-t',
        '0.2',
        '-c:v',
        'libvpx-vp9',
        video,
      ],
      { windowsHide: true },
    );
    execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=0.2',
        '-c:a',
        'libvorbis',
        audio,
      ],
      { windowsHide: true },
    );
    const inputs = await Promise.all([fs.readFile(video), fs.readFile(audio)]);
    const pinned = (bytes) => ({
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const descriptors = [
      { id: '/video.mp4', kind: 'video', inputs: inputs.map(pinned) },
      {
        id: '/voice.ogg',
        kind: 'concat-audio',
        inputs: [pinned(inputs[1]), pinned(inputs[1])],
      },
    ];
    const converter = new MediaConverter(
      path.join(directory, 'converted'),
      descriptors,
      ffmpeg,
    );
    await assert.rejects(converter.read('/unknown', inputs), /Unknown media/);
    await assert.rejects(
      converter.read('/video.mp4', [
        inputs[0],
        new Uint8Array(inputs[1].length),
      ]),
      /checksum mismatch/,
    );
    const [a, b] = await Promise.all([
      converter.read('/video.mp4', inputs),
      converter.read('/video.mp4', inputs),
    ]);
    assert.deepEqual(a, b);
    assert.equal(Buffer.from(a).subarray(4, 8).toString(), 'ftyp');
    const concatenated = await converter.read('/voice.ogg', [
      inputs[1],
      inputs[1],
    ]);
    assert.equal(Buffer.from(concatenated).subarray(0, 4).toString(), 'OggS');
    for (const [name, body] of [
      ['converted.mp4', a],
      ['joined.ogg', concatenated],
    ]) {
      const output = path.join(directory, name);
      await fs.writeFile(output, body);
      execFileSync(ffmpeg, ['-v', 'error', '-i', output, '-f', 'null', '-'], {
        windowsHide: true,
      });
    }
    converter.executable = path.join(directory, 'does-not-exist');
    assert.deepEqual(await converter.read('/video.mp4', inputs), a);
    const outputs = await fs.readdir(path.join(directory, 'converted'));
    assert.ok(outputs.every((name) => !name.startsWith('convert-')));
    const outputFile = outputs.find((name) => !name.includes('.'));
    await fs.writeFile(
      path.join(directory, 'converted', outputFile),
      'corrupt',
    );
    const descriptor =
      outputFile ===
      createHash('sha256')
        .update(
          JSON.stringify({
            version: 1,
            kind: 'video',
            inputs: inputs.map((body) => pinned(body).sha256),
          }),
        )
        .digest('hex')
        ? descriptors[0]
        : descriptors[1];
    await assert.rejects(
      converter.read(
        descriptor.id,
        descriptor.kind === 'video' ? inputs : [inputs[1], inputs[1]],
      ),
      /ENOENT/,
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('desktop source IDs remain stable across chapter subsets and oversized bodies are discarded', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-source-test-'),
  );
  const originalFetch = globalThis.fetch;
  const body = new TextEncoder().encode('shared chapter asset');
  const input = {
    id: 2718,
    filename: 'shared.bundle',
    url: 'https://source.example/shared',
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  try {
    const downloader = new SourceDownloader(directory, [input]);
    globalThis.fetch = async () => new Response(body);
    assert.deepEqual(await downloader.read(2718), body);
    await assert.rejects(downloader.read(0), /Unknown original/);
    await assert.rejects(downloader.read('2718'), /Unknown original/);
    assert.throws(
      () => new SourceDownloader(directory, [input, input]),
      /duplicate/,
    );
    await fs.unlink(path.join(directory, input.sha256));
    let canceled = 0;
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(input.bytes + 1));
          },
          cancel() {
            canceled++;
          },
        }),
      );
    await assert.rejects(
      new SourceDownloader(directory, [input]).read(2718),
      /checksum mismatch/,
    );
    assert.equal(canceled, 2);
    assert.deepEqual(await fs.readdir(directory), []);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('pinned downloads spend their one retry on a validated range after a socket drop', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-resume-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const body = Buffer.from('0123456789');
  const input = {
    id: 42,
    filename: 'pack.zip',
    url: 'https://source.example/pack.zip',
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  const etag = '"revision-a"';
  function dropped(headers = {}, prefix = body.subarray(0, 8)) {
    const stream = ReadableStream.from(
      (async function* () {
        yield prefix;
        throw new TypeError('terminated', {
          cause: { code: 'UND_ERR_SOCKET' },
        });
      })(),
    );
    return new Response(stream, {
      headers: { etag, 'content-length': '10', ...headers },
    });
  }
  function range(headers = {}, suffix = body.subarray(8)) {
    return new Response(suffix, {
      status: 206,
      headers: {
        etag,
        'content-range': 'bytes 8-9/10',
        'content-length': '2',
        ...headers,
      },
    });
  }

  let replies;
  const request = t.mock.method(globalThis, 'fetch', async () =>
    replies.shift()(),
  );
  async function run(first, second, failure, resumable = true) {
    request.mock.resetCalls();
    replies = [first, second];
    const downloader = new SourceDownloader(directory, [input]);
    const job = downloader.ensure(input.id);
    if (failure) {
      await assert.rejects(job, failure);
      assert.equal(downloader.getVerifiedFile(input.id), null);
    } else {
      const result = await job;
      assert.deepEqual(await fs.readFile(result.file), body);
      await fs.unlink(result.file);
    }
    assert.deepEqual(await fs.readdir(directory), []);
    assert.equal(request.mock.callCount(), 2);
    const [initial, retry] = request.mock.calls.map((c) => c.arguments[1]);
    assert.equal(initial.headers['Accept-Encoding'], 'identity');
    if (resumable) {
      assert.equal(retry.redirect, 'error');
      assert.equal(retry.headers.Range, 'bytes=8-');
      assert.equal(retry.headers['If-Range'], etag);
    } else {
      assert.deepEqual(retry.headers, initial.headers);
    }
  }

  await run(dropped, range);
  await run(dropped, dropped, /terminated/);
  await run(
    dropped,
    () => new Response(body, { headers: { 'content-range': 'bytes 0-9/10' } }),
    /Invalid original source range/,
  );
  // A server ignoring Range must replace even a corrupt prefix.
  const corrupt = Buffer.alloc(8);
  await run(
    () => dropped({}, corrupt),
    () => new Response(body),
  );
  await run(() => dropped({}, corrupt), range, /checksum mismatch/);
  await run(dropped, () => range({}, 'XX'), /checksum mismatch/);
  await run(dropped, () => range({}, 'X'), /checksum mismatch/);
  await run(dropped, () => range({}, 'XYZ'), /checksum mismatch/);
  for (const headers of [
    { 'content-range': 'bytes 7-8/10' },
    { 'content-range': 'bytes 8-9/11' },
    { 'content-range': 'bytes 8-9/*' },
    { 'content-length': '1' },
    { 'content-encoding': 'gzip' },
    { etag: '"revision-b"' },
    { etag: 'W/"revision-a"' },
  ]) {
    await run(dropped, () => range(headers), /Invalid original source range/);
  }
  for (const status of [403, 404, 416, 503]) {
    await run(
      dropped,
      () => new Response(null, { status }),
      new RegExp('HTTP ' + status),
    );
  }
  for (const headers of [
    { etag: 'W/"revision-a"' },
    { etag: 'unquoted' },
    { etag: '"first", "second"' },
    { 'content-length': '9' },
    { 'content-encoding': 'br' },
  ]) {
    await run(
      () => dropped(headers),
      () => new Response(body),
      null,
      false,
    );
  }
  const redirected = Object.defineProperty(dropped(), 'redirected', {
    value: true,
  });
  await run(
    () => redirected,
    () => new Response(body),
    null,
    false,
  );

  // Cancellation during the range request must close the retained writer.
  const downloader = new SourceDownloader(directory, [input]);
  replies = [
    dropped,
    () => {
      downloader.cancel();
      throw new DOMException('Canceled', 'AbortError');
    },
  ];
  await assert.rejects(downloader.ensure(input.id), { name: 'AbortError' });
  assert.deepEqual(await fs.readdir(directory), []);
});

test('SourceDownloader.ensure caches verified disk state and re-verifies if disk file changes', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-source-test-'),
  );
  const originalFetch = globalThis.fetch;
  const body = new TextEncoder().encode('verified-disk-asset-payload');
  const input = {
    id: 42,
    filename: 'pack.zip',
    url: 'https://source.example/pack.zip',
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };
  try {
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount++;
      return new Response(body);
    };
    const downloader = new SourceDownloader(directory, [input]);
    assert.equal(downloader.getVerifiedFile(42), null);

    const first = await downloader.ensure(42);
    assert.equal(first.verified, true);
    assert.equal(first.bytes, body.length);
    assert.equal(first.sha256, input.sha256);
    assert.equal(fetchCount, 1);

    const meta = downloader.getVerifiedFile(42);
    assert.ok(meta);
    assert.equal(meta.file, first.file);

    // Repeat ensure() within the same session uses verified stat cache without network.
    globalThis.fetch = async () => {
      throw Error('Offline');
    };
    const second = await downloader.ensure(42);
    assert.equal(second.file, first.file);
    assert.equal(second.verified, true);

    // Modify the file on disk with a bumped mtime -> must detect modification and re-verify!
    const corrupt = new Uint8Array(body.length).fill(9);
    await fs.writeFile(first.file, corrupt);
    const future = new Date(Date.now() + 10_000);
    await fs.utimes(first.file, future, future);
    globalThis.fetch = async () => new Response(corrupt);
    await assert.rejects(downloader.ensure(42), /checksum mismatch/);
    assert.equal(downloader.getVerifiedFile(42), null);
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('CRC32 stays unsigned across empty input, streamed downloads and disk reads', async (t) => {
  assert.equal(computeCrc32(new Uint8Array()), 0);
  assert.equal(computeCrc32(Buffer.from('123456789')), 0xcbf43926);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-crc-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  // Cross the default 64 KiB file read boundary at a different offset than fetch.
  const payload = new Uint8Array(64 * 1024 + 1);
  payload.set(Buffer.from('123456789'));
  const spec = {
    url: 'https://storage.sekai.best/asset.bin',
    bytes: payload.length,
    sha256: createHash('sha256').update(payload).digest('hex'),
  };
  const chunks = [
    payload.subarray(0, 9),
    new Uint8Array(),
    payload.subarray(9),
  ];
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(ReadableStream.from(chunks)),
  );
  const downloader = new SourceDownloader(directory, []);
  const downloaded = await downloader.ensureCatalogAsset(spec);
  const crc = computeCrc32(payload);
  assert.equal(downloaded.crc, String(crc));
  const cached = await new SourceDownloader(directory, []).ensureCatalogAsset({
    ...spec,
    crc,
  });
  assert.deepEqual(cached, downloaded);
  assert.equal(request.mock.callCount(), 1);
});

test('allowlisted-host downloader enforces strict HTTPS host/path/IP/redirect/CRC32/size security rules', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-allowlist-test-'),
  );
  const originalFetch = globalThis.fetch;
  try {
    // Valid allowlisted upstream URLs
    assert.ok(
      validateAllowlistedUrl(
        'https://storage.sekai.best/sekai-cn-assets/event_story/test.asset',
      ),
    );
    assert.ok(
      validateAllowlistedUrl(
        'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/events.json',
      ),
    );
    assert.ok(
      validateAllowlistedUrl(
        'https://prod-clientpatch.bluearchiveyostar.com/r96/TableBundles/TableCatalog.json',
      ),
    );

    // Rejections: arbitrary hosts, HTTP, loopback/private IPs, credentials, ports, path traversal, unallowlisted GitHub repos
    for (const bad of [
      'http://storage.sekai.best/test.json',
      'https://evil.example/payload.bin',
      'https://raw.githubusercontent.com/attacker/repo/main/events.json',
      'https://127.0.0.1/secret',
      'https://localhost/secret',
      'https://[::1]/secret',
      'https://192.168.1.10/secret',
      'https://10.0.0.1/secret',
      'https://user:pass@storage.sekai.best/test.json',
      'https://storage.sekai.best:8443/test.json',
      'https://storage.sekai.best/sekai-cn-assets/../secret',
      'https://storage.sekai.best/sekai-cn-assets/%2e%2e/secret',
      'https://storage.sekai.best/sekai-cn-assets/foo%5cbar',
      'https://ba.zmkimu.com/cn',
      'https://ba.zmkimu.com/jp?extra=1',
    ]) {
      assert.throws(() => validateAllowlistedUrl(bad), bad);
    }
    assert.equal(
      validateAllowlistedUrl('https://ba.zmkimu.com/jp').href,
      'https://ba.zmkimu.com/jp',
    );
    assert.equal(
      validateAllowlistedUrl('https://ba.zmkimu.com/gl').href,
      'https://ba.zmkimu.com/gl',
    );

    const downloader = new SourceDownloader(directory, []);
    const payload = new TextEncoder().encode('catalog-verified-ba-pack');
    const crc = computeCrc32(payload);
    const sha256 = createHash('sha256').update(payload).digest('hex');

    let fetches = 0;
    globalThis.fetch = async (url) => {
      fetches++;
      if (url.includes('redirect-config'))
        return Response.redirect(
          'https://ba.pokeguy.dev/com.YostarJP.BlueArchive/version.txt',
        );
      if (url.includes('redirect-key'))
        return Response.redirect('https://ba.zmkimu.com/jp');
      if (url.includes('redirect-evil')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/steal' },
        });
      }
      if (url.includes('huge.json')) {
        return new Response(new Uint8Array(2048));
      }
      return new Response(payload, {
        headers: { 'content-type': 'application/octet-stream' },
      });
    };

    // Valid allowlisted fetch
    const fetched = await downloader.fetchAllowlisted(
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/events.json',
      { maxBytes: 1024 },
    );
    assert.deepEqual(fetched.bytes, payload);

    // Reject redirect to non-allowlisted host
    await assert.rejects(
      downloader.fetchAllowlisted('https://storage.sekai.best/redirect-evil'),
      /not allowlisted/,
    );

    await assert.rejects(
      downloader.fetchAllowlisted(
        'https://yostar-serverinfo.bluearchiveyostar.com/redirect-config.json',
      ),
      /config redirect/,
    );
    await assert.rejects(
      downloader.fetchAllowlisted(
        'https://yostar-serverinfo.bluearchiveyostar.com/redirect-key.json',
      ),
      /config redirect/,
    );

    // Reject oversized response
    await assert.rejects(
      downloader.fetchAllowlisted('https://storage.sekai.best/huge.json', {
        maxBytes: 1024,
      }),
      /exceeds maximum allowed size/,
    );

    // Valid CRC32 + size catalog-verified asset download and disk cache reuse
    const assetUrl =
      'https://prod-clientpatch.bluearchiveyostar.com/r99/MediaResources/BG_Test.jpg';
    const beforeCount = fetches;
    const ensured = await downloader.ensureCatalogAsset({
      url: assetUrl,
      bytes: payload.byteLength,
      crc: String(crc),
      filename: 'BG_Test.jpg',
    });
    assert.equal(ensured.verified, true);
    assert.equal(ensured.sha256, sha256);
    assert.equal(ensured.crc, String(crc));
    assert.equal(fetches, beforeCount + 1);
    assert.ok(downloader.getVerifiedDynamicFile(ensured.key));

    // Reuse disk cache without hitting network
    globalThis.fetch = async () => {
      throw Error('Offline');
    };
    const cachedBytes = await downloader.readCatalogAsset({
      url: assetUrl,
      bytes: payload.byteLength,
      crc,
    });
    assert.deepEqual(cachedBytes, payload);

    // Reject CRC32 mismatch and missing verification metadata
    globalThis.fetch = async () => new Response(payload);
    await assert.rejects(
      downloader.ensureCatalogAsset({
        url: 'https://prod-clientpatch.bluearchiveyostar.com/r99/MediaResources/Bad.jpg',
        bytes: payload.byteLength,
        crc: (crc ^ 1) >>> 0,
      }),
      /Catalog checksum mismatch/,
    );
    await assert.rejects(
      downloader.ensureCatalogAsset({
        url: assetUrl,
        bytes: payload.byteLength,
      }),
      /requires CRC32 or SHA-256/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('BA CN downloads are restricted to the pinned publisher database', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-cn-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloader = new SourceDownloader(directory, []);
  const { url } = cnSnapshot;
  assert.equal(validateAllowlistedUrl(url).href, url);
  for (const other of [url + '?extra=1', url + '#extra', url + '/other'])
    assert.throws(() => validateAllowlistedUrl(other), /CN database URL/);
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.redirect('https://storage.sekai.best/test'),
  );
  for (const invalid of [
    { bytes: cnSnapshot.bytes + 1 },
    { crc: '0' },
    { sha256: '0'.repeat(64) },
  ])
    await assert.rejects(
      downloader.readCatalogAsset({ ...cnSnapshot, ...invalid }),
      /Invalid Blue Archive CN snapshot/,
    );
  assert.equal(request.mock.callCount(), 0);
  await assert.rejects(
    downloader.readCatalogAsset(cnSnapshot),
    /CN database redirect/,
  );
  assert.ok(
    request.mock.calls.every(({ arguments: [target] }) => target === url),
  );
  request.mock.mockImplementation(async () => new Response('truncated'));
  await assert.rejects(
    downloader.readCatalogAsset(cnSnapshot),
    /Catalog checksum mismatch/,
  );
  assert.deepEqual(await fs.readdir(path.join(directory, 'dynamic')), []);
});

test('catalog connection retries are bounded and preserve HTTP errors and cancellation', async (t) => {
  const downloader = new SourceDownloader(os.tmpdir(), []);
  const url =
    'https://prod-clientpatch.bluearchiveyostar.com/TableBundles/TableCatalog.bytes';
  function failure(code) {
    return new TypeError('fetch failed', {
      cause: Object.assign(new Error(code), { code }),
    });
  }
  const signals = [];
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (target, options) => {
      assert.equal(target, url);
      assert.equal(options.redirect, 'manual');
      signals.push(options.signal);
      if (signals.length === 1) throw failure('UND_ERR_CONNECT_TIMEOUT');
      if (signals.length === 2) throw failure('ECONNRESET');
      return new Response('catalog');
    },
  );
  const { bytes } = await downloader.fetchAllowlisted(url);
  assert.equal(new TextDecoder().decode(bytes), 'catalog');
  assert.equal(signals.length, 3);
  assert.equal(new Set(signals).size, 1);

  request.mock.mockImplementation(async () => {
    throw failure('ECONNRESET');
  });
  await assert.rejects(downloader.fetchAllowlisted(url), /fetch failed/);
  assert.equal(request.mock.callCount(), 6);

  request.mock.mockImplementation(
    async () => new Response(null, { status: 403 }),
  );
  await assert.rejects(downloader.fetchAllowlisted(url), /HTTP 403/);
  assert.equal(request.mock.callCount(), 7);

  request.mock.mockImplementation(async () => {
    setImmediate(() => downloader.cancel());
    throw failure('UND_ERR_CONNECT_TIMEOUT');
  });
  await assert.rejects(downloader.fetchAllowlisted(url), {
    name: 'AbortError',
  });
  assert.equal(request.mock.callCount(), 8);
});

test('GFL1 catalog SHA-1 verification stays scoped to the publisher CDNs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-gfl1-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloader = new SourceDownloader(directory, []);
  const payload = Buffer.from('verified GFL1 bundle');
  const url = 'https://gfus-cdn.sunborngame.com/android/test.ab';
  const spec = { url, bytes: payload.length };
  const sha1 = createHash('sha1').update(payload).digest('hex');
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(payload),
  );
  await assert.rejects(
    downloader.ensureCatalogAsset(spec),
    /requires CRC32 or SHA-256/,
  );
  for (const invalid of ['', 'a'.repeat(39), 'z'.repeat(40), sha256, 123]) {
    await assert.rejects(
      downloader.ensureCatalogAsset({ ...spec, sha1: invalid }),
      /SHA-1/,
    );
  }
  const other = 'https://storage.sekai.best/android/test.ab';
  await assert.rejects(
    downloader.ensureCatalogAsset({ ...spec, url: other, sha1 }),
    /SHA-1/,
  );
  assert.equal(request.mock.callCount(), 0);
  request.mock.mockImplementation(async (target) => {
    assert.equal(target, url);
    return Response.redirect(other);
  });
  await assert.rejects(
    downloader.ensureCatalogAsset({ ...spec, sha1 }),
    /not allowlisted/,
  );
  request.mock.mockImplementation(async () => new Response(payload));
  for (const invalid of [
    { sha1: '0'.repeat(40) },
    { sha1: '0'.repeat(40), sha256 },
    { sha1, sha256: '0'.repeat(64) },
    { sha1, crc: (computeCrc32(payload) ^ 1) >>> 0 },
  ]) {
    await assert.rejects(
      downloader.ensureCatalogAsset({ ...spec, ...invalid }),
      /Catalog checksum mismatch/,
    );
  }
  assert.deepEqual(await fs.readdir(path.join(directory, 'dynamic')), []);
});

test('GFL1 downloads verify SHA-1 on disk and keep cache identities separate', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-gfl1-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloader = new SourceDownloader(directory, []);
  const payload = Buffer.from('publisher audio');
  const sha1 = createHash('sha1').update(payload).digest('hex');
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const spec = {
    url: 'https://gf-cn.cdn.sunborngame.com/pc3080/test.dat',
    bytes: payload.length,
    sha1,
  };
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(payload),
  );
  const [first, shared] = await Promise.all([
    downloader.ensureCatalogAsset(spec),
    downloader.ensureCatalogAsset({ ...spec, sha1: sha1.toUpperCase() }),
  ]);
  assert.equal(first.key, shared.key);
  assert.equal(first.sha256, sha256);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(downloader.getVerifiedDynamicFile(first.key).sha256, sha256);
  const restarted = new SourceDownloader(directory, []);
  assert.equal((await restarted.ensureCatalogAsset(spec)).file, first.file);
  assert.equal(request.mock.callCount(), 1);

  await fs.writeFile(first.file, Buffer.alloc(payload.length));
  const future = new Date(Date.now() + 10000);
  await fs.utimes(first.file, future, future);
  assert.deepEqual(
    Buffer.from(await restarted.readCatalogAsset(spec)),
    payload,
  );
  assert.equal(request.mock.callCount(), 2);

  const another = await downloader.ensureCatalogAsset({
    ...spec,
    url: 'https://gf-cn.cdn.sunborngame.com/android/test.dat',
  });
  assert.notEqual(first.key, another.key);
  const nextPayload = Buffer.alloc(payload.length, 1);
  const nextSha1 = createHash('sha1').update(nextPayload).digest('hex');
  request.mock.mockImplementation(async () => new Response(nextPayload));
  const revised = await downloader.ensureCatalogAsset({
    ...spec,
    sha1: nextSha1,
  });
  assert.notEqual(first.key, revised.key);
  assert.deepEqual(await fs.readFile(first.file), payload);
  assert.deepEqual(await fs.readFile(revised.file), nextPayload);

  // The opaque cache key is not a SHA-256 digest of the file itself.
  const byDigest = { url: spec.url, bytes: spec.bytes, sha256: revised.key };
  await assert.rejects(
    downloader.ensureCatalogAsset(byDigest),
    /Catalog checksum mismatch/,
  );
  const pending = downloader.ensureCatalogAsset({ ...spec, sha1: nextSha1 });
  await assert.rejects(
    downloader.ensureCatalogAsset(byDigest),
    /Catalog checksum mismatch/,
  );
  await pending;
});

test('Blue Archive JP HTTP 403 errors fail fast, detect scheduled maintenance, and cache notice checks', async (t) => {
  assert.equal(activeBaJpMaintenance(null, 0), null);
  assert.equal(
    activeBaJpMaintenance(
      {
        Maintenance: {
          StartDate: '2026-12-23T11:00:00',
          EndDate: '2026-12-23T21:00:00',
        },
      },
      Date.parse('2026-12-23T10:59:59+09:00'),
    ),
    null,
  );
  assert.deepEqual(
    activeBaJpMaintenance(
      {
        Maintenance: {
          StartDate: '2026-12-23T11:00:00',
          EndDate: '2026-12-23T21:00:00',
        },
      },
      Date.parse('2026-12-23T15:00:00+09:00'),
    ),
    {
      startMs: Date.parse('2026-12-23T11:00:00+09:00'),
      endMs: Date.parse('2026-12-23T21:00:00+09:00'),
      endLabel: '2026-12-23 21:00 JST',
    },
  );
  assert.equal(
    activeBaJpMaintenance(
      {
        Maintenance: {
          StartDate: '2026-12-23T11:00:00',
          EndDate: '2026-12-23T21:00:00',
        },
      },
      Date.parse('2026-12-23T21:00:00+09:00'),
    ),
    null,
  );

  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-ba-403-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const now = new Date();
  const formatJst = (ms) => {
    const jst = new Date(ms + 9 * 60 * 60 * 1000);
    return jst.toISOString().slice(0, 19);
  };
  const startJst = formatJst(now.getTime() - 60 * 60 * 1000);
  const endJst = formatJst(now.getTime() + 2 * 60 * 60 * 1000);
  const expectedEndLabel = endJst.slice(0, 16).replace('T', ' ') + ' JST';

  const inputA = {
    id: 1,
    filename: 'FullPatch_Prologue_000.zip',
    url: 'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi/Android_PatchPack/FullPatch_Prologue_000.zip',
    bytes: 16,
    sha256: 'a'.repeat(64),
  };
  const inputB = {
    id: 2,
    filename: 'FullPatch_Prologue_001.zip',
    url: 'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi/Android_PatchPack/FullPatch_Prologue_001.zip',
    bytes: 16,
    sha256: 'b'.repeat(64),
  };

  let assetCalls = 0;
  let noticeCalls = 0;
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('prod-noticeindex.bluearchiveyostar.com')) {
      noticeCalls++;
      return new Response(
        JSON.stringify({
          Maintenance: { StartDate: startJst, EndDate: endJst },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    assetCalls++;
    return new Response('Request blocked.', { status: 403 });
  });

  const downloader = new SourceDownloader(directory, [inputA, inputB]);
  const [resA, resB] = await Promise.allSettled([
    downloader.ensure(1),
    downloader.ensure(2),
  ]);
  assert.equal(resA.status, 'rejected');
  assert.equal(resB.status, 'rejected');
  assert.match(resA.reason.message, /FullPatch_Prologue_000\.zip:/);
  assert.match(resA.reason.message, /scheduled maintenance/);
  assert.ok(resA.reason.message.includes(expectedEndLabel));
  assert.match(resA.reason.message, /HTTP 403/);
  // Each 403 fails fast (1 attempt per file) and shares a single notice check.
  assert.equal(assetCalls, 2);
  assert.equal(noticeCalls, 1);

  // Dynamic catalog assets also report maintenance and reuse the cached notice.
  await assert.rejects(
    downloader.ensureCatalogAsset({
      url: 'https://prod-clientpatch.bluearchiveyostar.com/r96_nvji95owgkbcxlmkb8mi/TableBundles/ExcelDB.db',
      bytes: 16,
      crc: '123',
      filename: 'ExcelDB.db',
    }),
    new RegExp(
      `ExcelDB\\.db:.*scheduled maintenance.*${expectedEndLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
    ),
  );
  assert.equal(assetCalls, 3);
  assert.equal(noticeCalls, 1);

  // Outside maintenance (or if notice check fails), explain HTTP 403 clearly.
  request.mock.mockImplementation(async (url) => {
    if (String(url).includes('prod-noticeindex.bluearchiveyostar.com')) {
      return new Response(null, { status: 503 });
    }
    return new Response('Request blocked.', { status: 403 });
  });
  const freshDownloader = new SourceDownloader(directory, [inputB]);
  await assert.rejects(
    freshDownloader.ensure(2),
    /FullPatch_Prologue_001\.zip: Blue Archive JP's asset server returned HTTP 403\. It may be under maintenance or blocking requests from your network or region\./,
  );
});

test('desktop preload strips Electron IPC error wrapper while preserving AbortError', async (t) => {
  let exposedApi;
  let invokeImpl = async () => 'ok';
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld(_name, api) {
            exposedApi = api;
          },
        },
        ipcRenderer: {
          invoke: (...args) => invokeImpl(...args),
          on() {},
          removeListener() {},
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  t.after(() => {
    Module._load = originalLoad;
  });

  const requireFromHere = Module.createRequire(import.meta.url);
  const preloadPath = requireFromHere.resolve('../desktop/preload.cjs');
  delete requireFromHere.cache[preloadPath];
  requireFromHere(preloadPath);
  assert.ok(exposedApi);

  invokeImpl = async () => {
    throw new Error(
      "Error invoking remote method 'onlystory:prepare-original': Error: FullPatch_Prologue_001.zip: Blue Archive JP is undergoing scheduled maintenance.",
    );
  };
  await assert.rejects(
    exposedApi.prepareOriginal(1),
    (error) =>
      error instanceof Error &&
      error.name === 'Error' &&
      error.message ===
        'FullPatch_Prologue_001.zip: Blue Archive JP is undergoing scheduled maintenance.',
  );

  invokeImpl = async () => {
    throw new Error(
      "Error invoking remote method 'onlystory:prepare-original': AbortError: The operation was aborted.",
    );
  };
  await assert.rejects(
    exposedApi.prepareOriginal(1),
    (error) =>
      error instanceof Error &&
      error.name === 'AbortError' &&
      error.message === 'The operation was aborted.',
  );
});

test('MediaConverter converts verified BA movies natively, remuxes VP9, and bounds concurrency', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-bavisual-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const logFile = path.join(directory, 'ffmpeg-invocations.jsonl');
  const activeFile = path.join(directory, 'active.txt');
  const peakFile = path.join(directory, 'peak.txt');
  const fakeFfmpeg = path.join(directory, 'fake-ffmpeg.cjs');
  await fs.writeFile(
    fakeFfmpeg,
    `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const out = args[args.length - 1];
const activePath = ${JSON.stringify(activeFile)};
const peakPath = ${JSON.stringify(peakFile)};
const logPath = ${JSON.stringify(logFile)};
const current = (fs.existsSync(activePath) ? Number(fs.readFileSync(activePath, 'utf8')) : 0) + 1;
fs.writeFileSync(activePath, String(current));
const prevPeak = fs.existsSync(peakPath) ? Number(fs.readFileSync(peakPath, 'utf8')) : 0;
if (current > prevPeak) fs.writeFileSync(peakPath, String(current));
fs.appendFileSync(logPath, JSON.stringify(args) + '\\n');
setTimeout(() => {
  fs.writeFileSync(path.join(process.cwd(), out), Buffer.from('00000018667479706d703432', 'hex'));
  const remaining = Math.max(0, Number(fs.readFileSync(activePath, 'utf8')) - 1);
  fs.writeFileSync(activePath, String(remaining));
}, 60);
`,
  );
  await fs.chmod(fakeFfmpeg, 0o755);

  const vp9Header = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from('webm-V_VP9-payload-bytes'),
  ]);
  const hevcHeader = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom-hevc-payload-bytes'),
  ]);
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  const verified = new Map([
    [
      'k1',
      { sha256: sha(vp9Header), size: vp9Header.length, filename: 'pv01.mp4' },
    ],
    [
      'k2',
      {
        sha256: sha(hevcHeader),
        size: hevcHeader.length,
        filename: 'pv02.mp4',
      },
    ],
    [
      'k3',
      {
        sha256: sha(vp9Header),
        size: vp9Header.length,
        filename: 'notvid.bin',
      },
    ],
  ]);

  const convertedDir = path.join(directory, 'converted');
  const converter = new MediaConverter(convertedDir, [], fakeFfmpeg, {
    maxConcurrent: 1,
    threads: 2,
  });

  await assert.rejects(
    converter.convertBaVisual(new Uint8Array(32), verified),
    /Unverified BA movie/,
  );
  await assert.rejects(
    converter.convertBaVisual(
      new Uint8Array(vp9Header),
      new Map([['k3', verified.get('k3')]]),
    ),
    /Unverified BA movie/,
  );

  const [outVp9, outHevc] = await Promise.all([
    converter.convertBaVisual(new Uint8Array(vp9Header), verified),
    converter.convertBaVisual(new Uint8Array(hevcHeader), verified),
  ]);
  assert.ok(outVp9.byteLength > 0);
  assert.ok(outHevc.byteLength > 0);
  // Bounded concurrency: maxConcurrent=1 must never overlap two spawns.
  assert.equal(Number(await fs.readFile(peakFile, 'utf8')), 1);
  // Live movies should not retain a duplicate disk copy in convertedDir.
  assert.deepEqual(await fs.readdir(convertedDir), []);

  const calls = (await fs.readFile(logFile, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(calls.length, 2);
  const vp9Call = calls.find((a) => a.includes('matroska'));
  const hevcCall = calls.find((a) => a.includes('mov'));
  assert.ok(vp9Call && vp9Call[vp9Call.indexOf('-c:v') + 1] === 'copy');
  assert.ok(hevcCall && hevcCall[hevcCall.indexOf('-c:v') + 1] === 'libx264');
  assert.equal(hevcCall[hevcCall.indexOf('-threads') + 1], '2');
  assert.equal(hevcCall[hevcCall.indexOf('-preset') + 1], 'veryfast');
});

test('computeCrc32 matches IEEE 802.3 standard vector and multi-chunk streaming downloads', async (t) => {
  assert.equal(computeCrc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(computeCrc32(Buffer.alloc(0)), 0);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-crc-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloader = new SourceDownloader(directory, []);
  const chunks = [
    Buffer.from('chunk-one-payload-'),
    Buffer.from('chunk-two-payload-'),
    Buffer.from('chunk-three-final'),
  ];
  const combined = Buffer.concat(chunks);
  const expectedCrc = computeCrc32(combined);
  const expectedSha256 = createHash('sha256').update(combined).digest('hex');

  t.mock.method(globalThis, 'fetch', async () => {
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  });

  const ensured = await downloader.ensureCatalogAsset({
    url: 'https://prod-clientpatch.bluearchiveyostar.com/test/chunked.bin',
    bytes: combined.length,
    crc: String(expectedCrc),
    filename: 'chunked.bin',
  });
  assert.equal(ensured.sha256, expectedSha256);
  assert.equal(ensured.crc, String(expectedCrc));
  assert.deepEqual(await fs.readFile(ensured.file), combined);
});

test('desktop BA sync reads only missing script blobs with or without a group index', async (t) => {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-groups-'),
  );
  const file = path.join(tempRoot, 'scripts.db');
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    return fs.rm(tempRoot, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB)');
  const insert = db.prepare('INSERT INTO ScenarioScriptDBSchema VALUES (?, ?)');
  function add(id, selection, teen = false) {
    // Global ScenarioScriptExcel fields 0, 1 and 14.
    const b = Buffer.alloc(64);
    b.writeUInt32LE(40);
    b.writeUInt16LE(34, 4);
    b.writeUInt16LE(24, 6);
    b.writeUInt16LE(8, 8);
    b.writeUInt16LE(16, 10);
    b.writeUInt16LE(20, 36);
    b.writeInt32LE(36, 40);
    b.writeBigInt64LE(BigInt(id), 48);
    b.writeInt32LE(selection, 56);
    b[60] = Number(teen);
    insert.run(id, b);
  }
  const large = 83300100100;
  add(large, 3);
  add(20, 4);
  add(10, 5);
  add(large, 6, true);
  add(30, 7, true);
  add(large, 2);

  // Mode lookup must still match a back link to an already cached group.
  db.exec('CREATE TABLE ScenarioModeDBSchema (Bytes BLOB)');
  const mode = Buffer.alloc(76);
  mode.writeUInt32LE(52);
  mode.writeUInt16LE(46, 4);
  mode.writeUInt16LE(12, 6);
  mode.writeUInt16LE(4, 8); // ModeId
  mode.writeUInt16LE(8, 48); // BackScenarioGroupId
  mode.writeInt32LE(48, 52);
  mode.writeInt32LE(1, 56);
  mode.writeUInt32LE(4, 60);
  mode.writeUInt32LE(1, 64);
  mode.writeBigInt64LE(20n, 68);
  db.prepare('INSERT INTO ScenarioModeDBSchema VALUES (?)').run(mode);

  // Count the blobs SQLite hands to JS, including rows discarded before decoding.
  const prepare = DatabaseSync.prototype.prepare;
  let blobs = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    // Simulate a SQLite build without json_each.
    if (/\bjson_each\b/i.test(sql)) throw Error('no such table: json_each');
    const stmt = prepare.call(this, sql);
    if (/ScenarioScriptDBSchema/i.test(sql)) {
      const iterate = stmt.iterate.bind(stmt);
      stmt.iterate = function* (...args) {
        for (const row of iterate(...args)) {
          if (row.Bytes) blobs++;
          yield row;
        }
      };
    }
    return stmt;
  });
  const extract = (existingGroups) => {
    blobs = 0;
    return extractBaCatalogFromFile(file, {
      tempRoot,
      region: 'gl',
      schema: glSchema,
      keyCandidates: [],
      existingGroups,
    });
  };
  const full = await extract([]);
  assert.equal(blobs, 6);
  assert.deepEqual(full.allGroupIds, [10, 20, large]);
  for (const indexed of [false, true]) {
    if (indexed)
      db.exec('CREATE INDEX by_group ON ScenarioScriptDBSchema(GroupId DESC)');
    assert.deepEqual(await extract([99]), full);
    assert.equal(blobs, 6);
    const partial = await extract([20, 20, 99]);
    assert.equal(blobs, 5);
    assert.deepEqual(partial, {
      ...full,
      groupRows: full.groupRows.filter(([id]) => id !== 20),
    });
    assert.deepEqual(partial.modes[0].BackScenarioGroupId, [20]);
    assert.deepEqual(
      partial.groupRows.map(([id, rows]) => [
        id,
        rows.map((row) => row.SelectionGroup),
      ]),
      [
        [10, [5]],
        [large, [3, 2]],
      ],
    );
    const cached = await extract([large, 30, 20, 10, 99]);
    assert.equal(blobs, 0);
    assert.deepEqual(cached.allGroupIds, [10, 20, 30, large]);
    assert.equal(cached.totalGroupsInDb, 4);
    assert.deepEqual(cached.groupRows, []);
    assert.deepEqual(cached.modes, partial.modes);
  }

  // The original scan converts NULL to 0 and text to numbers after ordering.
  // Binding the converted values in SQL would lose rows or change their order.
  db.exec(`
    ALTER TABLE ScenarioScriptDBSchema RENAME TO scripts;
    CREATE TABLE ScenarioScriptDBSchema (GroupId TEXT, Bytes BLOB);
    INSERT INTO ScenarioScriptDBSchema
      SELECT CASE GroupId WHEN 10 THEN NULL WHEN 20 THEN '20' ELSE '00' || GroupId END, Bytes
      FROM scripts ORDER BY rowid;
  `);
  const textIds = await extract([]);
  assert.deepEqual(textIds.allGroupIds, [0, large, 20]);
  assert.deepEqual(await extract([20]), {
    ...textIds,
    groupRows: textIds.groupRows.filter(([id]) => id !== 20),
  });
});

test('desktop BA sync can cancel while scanning entirely cached groups', async (t) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'onlystory-abort-'));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  const file = path.join(tempRoot, 'scripts.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);
    WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n < 9000)
    INSERT INTO ScenarioScriptDBSchema SELECT 10, zeroblob(8) FROM rows;
  `);
  db.close();

  const controller = new AbortController();
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    if (/ScenarioScriptDBSchema/i.test(sql))
      setImmediate(() => controller.abort());
    return prepare.call(this, sql);
  });
  await assert.rejects(
    extractBaCatalogFromFile(file, {
      tempRoot,
      region: 'gl',
      schema: glSchema,
      keyCandidates: [],
      existingGroups: [10],
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(await fs.readdir(tempRoot), ['scripts.db']);
});

test('main-process BA database extractor streams SQLCipher decrypt, queries node:sqlite, filters localize, skips existing groups, and cleans temp files', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-ba-db-test-'),
  );
  const tempRoot = path.join(directory, 'ba-db-tmp');
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const encodeScenarioRow = (groupId, scriptKr, textJp) => {
    const enc = new TextEncoder();
    const krBytes = enc.encode(scriptKr);
    const jpBytes = enc.encode(textJp);
    const buf = new Uint8Array(512);
    const view = new DataView(buf.buffer);
    const vtOffset = 4;
    const vtSize = 4 + 11 * 2;
    const tableOffset = 32;
    view.setUint32(0, tableOffset, true);
    view.setUint16(vtOffset, vtSize, true);
    view.setUint16(vtOffset + 2, 48, true);
    view.setInt32(tableOffset, tableOffset - vtOffset, true);
    view.setUint16(vtOffset + 4 + 0 * 2, 8, true);
    view.setBigInt64(tableOffset + 8, BigInt(groupId), true);
    let strCursor = tableOffset + 48;
    view.setUint16(vtOffset + 4 + 8 * 2, 28, true);
    view.setUint32(tableOffset + 28, strCursor - (tableOffset + 28), true);
    view.setUint32(strCursor, krBytes.length, true);
    buf.set(krBytes, strCursor + 4);
    strCursor += 4 + krBytes.length + 1;
    strCursor = (strCursor + 3) & ~3;
    view.setUint16(vtOffset + 4 + 9 * 2, 32, true);
    view.setUint32(tableOffset + 32, strCursor - (tableOffset + 32), true);
    view.setUint32(strCursor, jpBytes.length, true);
    buf.set(jpBytes, strCursor + 4);
    strCursor += 4 + jpBytes.length + 1;
    return buf.slice(0, strCursor);
  };

  const encodeLocalizeRow = (keyHash, jpText) => {
    const enc = new TextEncoder();
    const jpBytes = enc.encode(jpText);
    const buf = new Uint8Array(256);
    const view = new DataView(buf.buffer);
    const vtOffset = 4;
    const vtSize = 4 + 6 * 2;
    const tableOffset = 24;
    view.setUint32(0, tableOffset, true);
    view.setUint16(vtOffset, vtSize, true);
    view.setUint16(vtOffset + 2, 24, true);
    view.setInt32(tableOffset, tableOffset - vtOffset, true);
    // Key (UInt32, field 0 @+4)
    view.setUint16(vtOffset + 4 + 0 * 2, 4, true);
    view.setUint32(tableOffset + 4, keyHash >>> 0, true);
    // Jp (String, field 2 @+8)
    const strCursor = tableOffset + 24;
    view.setUint16(vtOffset + 4 + 2 * 2, 8, true);
    view.setUint32(tableOffset + 8, strCursor - (tableOffset + 8), true);
    view.setUint32(strCursor, jpBytes.length, true);
    buf.set(jpBytes, strCursor + 4);
    return buf.slice(0, strCursor + 4 + jpBytes.length + 1);
  };

  const encodeEventSeason = (eventId, name) => {
    const enc = new TextEncoder();
    const nameBytes = enc.encode(name);
    const buf = new Uint8Array(256);
    const view = new DataView(buf.buffer);
    const vtOffset = 4;
    const vtSize = 4 + 4 * 2;
    const tableOffset = 20;
    view.setUint32(0, tableOffset, true);
    view.setUint16(vtOffset, vtSize, true);
    view.setUint16(vtOffset + 2, 24, true);
    view.setInt32(tableOffset, tableOffset - vtOffset, true);
    // EventContentId (Int64, field 0 @+8)
    view.setUint16(vtOffset + 4 + 0 * 2, 8, true);
    view.setBigInt64(tableOffset + 8, BigInt(eventId), true);
    // Name (String, field 1 @+16)
    const strCursor = tableOffset + 24;
    view.setUint16(vtOffset + 4 + 1 * 2, 16, true);
    view.setUint32(tableOffset + 16, strCursor - (tableOffset + 16), true);
    view.setUint32(strCursor, nameBytes.length, true);
    buf.set(nameBytes, strCursor + 4);
    return buf.slice(0, strCursor + 4 + nameBytes.length + 1);
  };

  const encodeEventScenario = (id, eventId, groupIds) => {
    const buf = new Uint8Array(256);
    const view = new DataView(buf.buffer);
    const vtOffset = 4;
    const vtSize = 4 + 10 * 2;
    const tableOffset = 32;
    view.setUint32(0, tableOffset, true);
    view.setUint16(vtOffset, vtSize, true);
    view.setUint16(vtOffset + 2, 32, true);
    view.setInt32(tableOffset, tableOffset - vtOffset, true);
    // Id (Int64, field 0 @+8)
    view.setUint16(vtOffset + 4 + 0 * 2, 8, true);
    view.setBigInt64(tableOffset + 8, BigInt(id), true);
    // EventContentId (Int64, field 1 @+16)
    view.setUint16(vtOffset + 4 + 1 * 2, 16, true);
    view.setBigInt64(tableOffset + 16, BigInt(eventId), true);
    // ScenarioGroupId (Int64[], field 8 @+24)
    const vecPos = tableOffset + 32;
    view.setUint16(vtOffset + 4 + 8 * 2, 24, true);
    view.setUint32(tableOffset + 24, vecPos - (tableOffset + 24), true);
    view.setUint32(vecPos, groupIds.length, true);
    for (let i = 0; i < groupIds.length; i++) {
      view.setBigInt64(vecPos + 4 + i * 8, BigInt(groupIds[i]), true);
    }
    return buf.slice(0, vecPos + 4 + groupIds.length * 8);
  };

  // Build a real SQLite DB with 80 reserved bytes per page (SQLCipher 4 layout).
  const plainFile = path.join(directory, 'plain.db');
  {
    const seed = new DatabaseSync(plainFile);
    seed.exec('PRAGMA page_size = 4096; CREATE TABLE _t (x); DROP TABLE _t;');
    seed.close();
    const raw = await fs.readFile(plainFile);
    raw[20] = 80;
    await fs.writeFile(plainFile, raw);
    const db = new DatabaseSync(plainFile);
    db.exec('VACUUM;');
    db.exec(
      'CREATE TABLE ScenarioScriptDBSchema (GroupId INTEGER, Bytes BLOB);',
    );
    db.exec('CREATE TABLE ScenarioCharacterNameDBSchema (Bytes BLOB);');
    db.exec('CREATE TABLE LocalizeDBSchema (Bytes BLOB);');
    db.exec('CREATE TABLE EventContentSeasonDBSchema (Bytes BLOB);');
    db.exec('CREATE TABLE EventContentScenarioDBSchema (Bytes BLOB);');
    const insertScript = db.prepare(
      'INSERT INTO ScenarioScriptDBSchema (GroupId, Bytes) VALUES (?, ?)',
    );
    insertScript.run(
      991001,
      encodeScenarioRow(991001, '#title;Existing Ep', '既存エピソード'),
    );
    insertScript.run(
      991002,
      encodeScenarioRow(991002, '#title;Fresh Ep', '新しいエピソード'),
    );
    const insertSeason = db.prepare(
      'INSERT INTO EventContentSeasonDBSchema (Bytes) VALUES (?)',
    );
    insertSeason.run(encodeEventSeason(801, 'Event_Name_801'));
    const insertEventSc = db.prepare(
      'INSERT INTO EventContentScenarioDBSchema (Bytes) VALUES (?)',
    );
    insertEventSc.run(encodeEventScenario(1, 801, [991001, 991002]));
    const insertLoc = db.prepare(
      'INSERT INTO LocalizeDBSchema (Bytes) VALUES (?)',
    );
    insertLoc.run(
      encodeLocalizeRow(scriptNameHash('Event_Name_801'), '夏のイベント'),
    );
    insertLoc.run(
      encodeLocalizeRow(
        scriptNameHash('ScCutScene_52000_01_01_Original_009'),
        '字幕',
      ),
    );
    insertLoc.run(
      encodeLocalizeRow(scriptNameHash('Unrelated_UI_String'), '不要な文字列'),
    );
    db.close();
  }

  const encryptSqlCipher = (plainBytes, keyHex) => {
    const paddedLen = Math.ceil(plainBytes.length / 4096) * 4096;
    const plain = Buffer.alloc(paddedLen);
    plain.set(plainBytes);
    const key = Buffer.from(keyHex, 'hex');
    const salt = Buffer.alloc(16, 19);
    const iv = Buffer.alloc(16, 29);
    const macKey = pbkdf2Sync(
      key,
      salt.map((b) => b ^ 0x3a),
      2,
      32,
      'sha512',
    );
    const encrypted = Buffer.alloc(paddedLen);
    for (let pageNo = 1; pageNo <= paddedLen / 4096; pageNo++) {
      const base = (pageNo - 1) * 4096;
      const offset = pageNo === 1 ? 16 : 0;
      const cipher = createCipheriv('aes-256-cbc', key, iv);
      cipher.setAutoPadding(false);
      encrypted.set(
        Buffer.concat([
          cipher.update(plain.subarray(base + offset, base + 4016)),
          cipher.final(),
        ]),
        base + offset,
      );
      encrypted.set(iv, base + 4016);
      const number = Buffer.alloc(4);
      number.writeUInt32LE(pageNo);
      const mac = createHmac('sha512', macKey)
        .update(encrypted.subarray(base + offset, base + 4032))
        .update(number)
        .digest();
      encrypted.set(mac, base + 4032);
    }
    encrypted.set(salt);
    return encrypted;
  };

  const plainBytes = await fs.readFile(plainFile);
  const rotatedKey = 'd'.repeat(64);
  const wrongKey = '1'.repeat(64);
  const encryptedBytes = encryptSqlCipher(plainBytes, rotatedKey);
  const encryptedCrc = computeCrc32(encryptedBytes);
  const dbUrl =
    'https://prod-clientpatch.bluearchiveyostar.com/r99/TableBundles/ExcelDB.db';

  let remoteKeyFetches = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'https://ba.zmkimu.com/jp') {
      remoteKeyFetches++;
      return new Response(rotatedKey + '\n');
    }
    if (url === dbUrl) {
      return new Response(encryptedBytes);
    }
    return new Response('not found', { status: 404 });
  });

  const downloader = new SourceDownloader(
    path.join(directory, 'originals'),
    [],
  );
  const spec = {
    url: dbUrl,
    bytes: encryptedBytes.byteLength,
    crc: String(encryptedCrc),
    filename: 'ExcelDB.db',
  };

  // 1. Key fallback + remote key resolution + existingGroups skip + localize filtering.
  const extracted = await extractBaCatalog(
    downloader,
    {
      spec,
      region: 'jp',
      keyCandidates: [wrongKey],
      allowRemoteKey: true,
      schema: jpSchema,
      allowShiftProbe: true,
      existingGroups: [991001],
    },
    tempRoot,
  );
  assert.equal(remoteKeyFetches, 1);
  assert.equal(extracted.totalGroupsInDb, 2);
  assert.deepEqual(extracted.allGroupIds.sort(), [991001, 991002]);
  assert.deepEqual(
    extracted.groupRows.map(([g]) => g),
    [991002],
  );
  assert.equal(extracted.groupRows[0][1][0].TextJp, '新しいエピソード');
  // Event titles and Timeline captions cross IPC. Unrelated UI strings stay out.
  assert.deepEqual(extracted.localizeEntries, [
    [scriptNameHash('Event_Name_801'), '夏のイベント'],
    [scriptNameHash('ScCutScene_52000_01_01_Original_009'), '字幕'],
  ]);
  // Temp directory is completely cleaned up after extraction.
  assert.deepEqual(await fs.readdir(tempRoot), []);

  // 2. Authentication failure when allowRemoteKey is false and key is wrong, plus cleanup.
  await assert.rejects(
    extractBaCatalog(
      downloader,
      {
        spec,
        region: 'jp',
        keyCandidates: [wrongKey],
        allowRemoteKey: false,
        schema: jpSchema,
        allowShiftProbe: false,
      },
      tempRoot,
    ),
    /authentication failed at page 1/,
  );
  assert.deepEqual(await fs.readdir(tempRoot), []);

  // Other regions are unsupported. CN accepts only the pinned mainland
  // database, never a JP or Global URL with a different region label.
  const invalid = (region) =>
    extractBaCatalog(
      downloader,
      {
        spec,
        region,
        keyCandidates: [rotatedKey],
        allowRemoteKey: false,
        schema: jpSchema,
        allowShiftProbe: false,
      },
      tempRoot,
    );
  await assert.rejects(invalid('unknown'), /Invalid Blue Archive region/);
  await assert.rejects(
    invalid('cn'),
    /Invalid Blue Archive mainland snapshot request/,
  );
});

test('Global MD5 verification is limited to Nexon and rechecks disk contents on restart', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-ba-gl-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const payload = Buffer.from('global model');
  const spec = {
    url: 'https://ba.dn.nexoncdn.co.kr/com.nexon.bluearchive/test/GameData/Android/actor.bundle',
    bytes: payload.length,
    md5: createHash('md5').update(payload).digest('hex'),
  };
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(payload),
  );
  const downloader = new SourceDownloader(directory, []);
  await assert.rejects(
    downloader.ensureCatalogAsset({
      ...spec,
      url: 'https://prod-clientpatch.bluearchiveyostar.com/test.bundle',
    }),
    /MD5/,
  );
  await assert.rejects(
    downloader.ensureCatalogAsset({ ...spec, md5: 'invalid' }),
    /MD5/,
  );
  const first = await downloader.ensureCatalogAsset(spec);
  assert.equal(request.mock.callCount(), 1);
  await new SourceDownloader(directory, []).ensureCatalogAsset(spec);
  assert.equal(request.mock.callCount(), 1);
  await fs.writeFile(first.file, Buffer.alloc(payload.length));
  await new SourceDownloader(directory, []).ensureCatalogAsset(spec);
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(await fs.readFile(first.file), payload);
  await assert.rejects(
    downloader.ensureCatalogAsset({ ...spec, md5: '0'.repeat(32) }),
    /checksum mismatch/,
  );
});

test('live BA visual conversion checks catalog bytes and discards all audio for WebM and HEVC', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'onlystory-visual-test-'),
  );
  try {
    const converter = new MediaConverter(
      path.join(root, 'convert'),
      [],
      ffmpeg,
    );
    for (const [container, codec, expected] of [
      ['webm', 'libvpx-vp9', 'vp09'],
      ['mp4', 'libx265', 'avc1'],
    ]) {
      const input = path.join(root, 'source.' + container);
      execFileSync(
        ffmpeg,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=blue:s=64x64:r=10',
          '-f',
          'lavfi',
          '-i',
          'anullsrc',
          '-t',
          '0.3',
          '-c:a',
          container === 'mp4' ? 'aac' : 'libopus',
          '-c:v',
          codec,
          '-threads',
          '1',
          ...(codec === 'libx265'
            ? ['-x265-params', 'pools=none:log-level=error']
            : []),
          input,
        ],
        { windowsHide: true },
      );
      const bytes = await fs.readFile(input);
      const registry = new Map([
        [
          'key',
          {
            sha256: createHash('sha256').update(bytes).digest('hex'),
            size: bytes.length,
            filename: 'Test_Video.mp4',
          },
        ],
      ]);
      await assert.rejects(
        converter.convertBaVisual(bytes, new Map()),
        /Unverified/,
      );
      await assert.rejects(
        converter.convertBaVisual(Buffer.alloc(bytes.length), registry),
        /Unverified/,
      );
      const visual = await converter.convertBaVisual(bytes, registry);
      const output = path.join(root, container + '.mp4');
      await fs.writeFile(output, visual);
      assert.ok(Buffer.from(visual).includes(expected));
      assert.ok(!Buffer.from(visual).includes('soun'));
      execFileSync(
        ffmpeg,
        [
          '-v',
          'error',
          '-xerror',
          '-i',
          output,
          '-map',
          '0:v:0',
          '-f',
          'null',
          '-',
        ],
        { windowsHide: true },
      );
    }
    assert.deepEqual(await fs.readdir(path.join(root, 'convert')), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
