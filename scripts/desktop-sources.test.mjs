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
import { extractBaCatalog, scriptNameHash } from '../desktop/ba-database.cjs';
import jpSchema from './ba-jp-schema-1.73.json' with { type: 'json' };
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
  // Only the referenced Event_Name_801 string crosses IPC; unrelated strings are filtered out.
  assert.deepEqual(extracted.localizeEntries, [
    [scriptNameHash('Event_Name_801'), '夏のイベント'],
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

  // 3. Invalid request validation rejects bad region / keys / schema.
  await assert.rejects(
    extractBaCatalog(
      downloader,
      {
        spec,
        region: 'cn',
        keyCandidates: [rotatedKey],
        allowRemoteKey: false,
        schema: jpSchema,
        allowShiftProbe: false,
      },
      tempRoot,
    ),
    /Invalid Blue Archive region/,
  );
});
