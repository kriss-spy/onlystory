import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';

test('web release preserves static files and refuses private assets', async (t) => {
  const cwd = mkdtempSync(resolve(tmpdir(), 'onlystory-web-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pack = () =>
    spawnSync(process.execPath, [resolve('scripts/package-web.mjs')], {
      cwd,
      encoding: 'utf8',
    });
  mkdirSync(resolve(cwd, 'dist/assets'), { recursive: true });
  mkdirSync(resolve(cwd, 'scripts'));
  const files = {
    'index.html': Buffer.from('<!doctype html>'),
    'assets/recipe.json.gz': gzipSync('{"id":1}'),
    'assets/表紙.webp': Buffer.from([0, 128, 255]),
    'serve.mjs': Buffer.from('console.log("serve")'),
  };
  for (const [name, bytes] of Object.entries(files))
    writeFileSync(
      resolve(
        cwd,
        name === 'serve.mjs' ? 'scripts/serve-web.mjs' : 'dist/' + name,
      ),
      bytes,
    );
  const result = pack();
  assert.equal(result.status, 0, result.stderr);
  for (const name of [
    'desktop/ba-russian.cjs',
    'desktop/ba-russian.json',
    'desktop/ba-russian-release.mjs',
  ])
    files[name] = readFileSync(new URL('../' + name, import.meta.url));
  const archive = readFileSync(resolve(cwd, 'release/Onlystory-web.zip'));
  const reader = new ZipReader(new Uint8ArrayReader(archive), {
    useWebWorkers: false,
  });
  try {
    const entries = await reader.getEntries();
    assert.deepEqual(
      entries.map((e) => e.filename).sort(),
      [...Object.keys(files), 'START-HERE.txt'].sort(),
    );
    for (const entry of entries) {
      const bytes = Buffer.from(
        await entry.getData(new Uint8ArrayWriter(), { checkSignature: true }),
      );
      if (entry.filename === 'START-HERE.txt')
        assert.match(bytes.toString(), /node serve\.mjs/);
      else assert.deepEqual(bytes, files[entry.filename]);
      assert.equal(
        entry.compressionMethod,
        /\.(gz|webp)$/.test(entry.filename) ? 0 : 8,
      );
    }
  } finally {
    await reader.close();
  }
  mkdirSync(resolve(cwd, 'dist/assets/private'));
  const refused = pack();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /must not contain game asset files/);
});
