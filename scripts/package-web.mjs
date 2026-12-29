import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { Zip } from 'fflate';

// fflate writes classic ZIP. Fail rather than truncate its 16/32-bit fields.
let files = 0,
  size = 0;
const chunks = [];
const writer = new Zip((error, chunk) => {
  if (error) throw error;
  size += chunk.length;
  if (size >= 0xffffffff) throw Error('Web release requires ZIP64');
  chunks.push(chunk);
});

function addFile(filename, bytes) {
  if (++files >= 0xffff || bytes.length >= 0xffffffff)
    throw Error('Web release requires ZIP64');
  // Recipes and artwork are already compressed. Feed each complete entry
  // directly to fflate, using Node's native CRC and raw DEFLATE for the rest.
  const store = /\.(gz|webp)$/i.test(filename);
  const entry = {
    filename,
    size: bytes.length,
    crc: crc32(bytes),
    compression: store ? 0 : 8,
  };
  writer.add(entry);
  entry.ondata(null, store ? bytes : deflateRawSync(bytes), true);
}

function add(directory, prefix = '') {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'private')
      throw Error(
        'A standalone web release must not contain game asset files.',
      );
    const file = path.join(directory, entry.name),
      name = prefix + entry.name;
    if (entry.isDirectory()) add(file, name + '/');
    else addFile(name, fs.readFileSync(file));
  }
}
add('dist');
addFile('serve.mjs', fs.readFileSync('scripts/serve-web.mjs'));
for (const name of [
  'desktop/ba-russian.cjs',
  'desktop/ba-russian.json',
  'desktop/ba-russian-release.mjs',
])
  addFile(name, fs.readFileSync(new URL('../' + name, import.meta.url)));
addFile(
  'START-HERE.txt',
  Buffer.from(
    'Onlystory web app (Linux and Windows)\n\nInstall Node.js 22.12 or newer. Extract this archive, open a terminal here, and run:\n\n  node serve.mjs\n\nOpen http://127.0.0.1:4173 in Chrome or Chromium. Keep the terminal open during initial setup and downloads. Do not open index.html through file://.\n\nBA requires original-file imports in the browser. PJSK and GFL1 support downloads. To update a silent GFL1 download, open its story menu and choose Download again. GFL2 needs a separate prepared library host. Progress and downloads are specific to this browser profile and address.\n\nPublic hosting requires HTTPS and SPA fallback. Missing /private/ files must return 404. This local runner listens on loopback only.\n',
  ),
);
writer.end();
fs.mkdirSync('release', { recursive: true });
fs.writeFileSync('release/Onlystory-web.zip', Buffer.concat(chunks));
console.log(
  'Saved release/Onlystory-web.zip. Serve over HTTPS for installation and offline launch.',
);
