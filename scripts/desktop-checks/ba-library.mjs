import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import path from 'node:path';

// Populate the native verified cache only from byte-identical local media files.
// Never download a substitute when a library entry is missing.
export async function localMusic(root) {
  if (!root) return;
  // An optional track inspection report lets the sweep exercise silent
  // movies. Keep audio-bearing and uninspected containers local-only.
  const inspection = process.env.BA_VIDEO_INSPECTION;
  const videos = {};
  if (inspection)
    for (const line of readFileSync(inspection, 'utf8').trim().split('\n')) {
      const [, name, url, bytes, handlers] = JSON.parse(line);
      if (
        Array.isArray(handlers) &&
        handlers.length === 1 &&
        handlers[0] === 'vide' &&
        Number.isSafeInteger(bytes) &&
        bytes > 0 &&
        url.endsWith('/' + name) &&
        /^\w+_Video(?:_\w+)?\.mp4$/i.test(name)
      )
        videos[url] = bytes;
    }
  const tracks = {};
  for (const name of readdirSync(root, { recursive: true })) {
    if (!/\.(ogg|mp4|mp3|webm)$/i.test(name)) continue;
    const file = path.resolve(root, name);
    const bytes = readFileSync(file);
    tracks[bytes.length + ':' + createHash('md5').update(bytes).digest('hex')] =
      file;
    tracks[bytes.length + ':' + crc32(bytes)] = file;
  }
  console.log(new Set(Object.values(tracks)).size, 'local media files indexed');
  return (app) =>
    app.evaluate(
      ({ app }, { tracks, videos }) => {
        const approved = new Set();
        const mod = process.getBuiltinModule('module');
        const fs = process.getBuiltinModule('fs/promises');
        const path = process.getBuiltinModule('path');
        const { SourceDownloader } = mod.createRequire(
          path.join(app.getAppPath(), 'main.cjs'),
        )('./source-downloader.cjs');
        const load = SourceDownloader.prototype.loadDynamicAsset;
        SourceDownloader.prototype.loadDynamicAsset = async function (
          spec,
          signal,
        ) {
          if (videos[spec.url] === spec.bytes && spec.bytes > 0)
            approved.add(spec.url);
          if (
            !approved.has(spec.url) &&
            !/^AMB_[a-z0-9_]+\.ogg$/i.test(spec.filename) &&
            !/\/(VOC[^/]*|SFX|Voice)\//i.test(spec.url) &&
            /\/bgm\/|\.(ogg|mp4|webm|mp3)$/i.test(
              decodeURIComponent(new URL(spec.url).pathname),
            )
          ) {
            const file = tracks[spec.bytes + ':' + (spec.md5 ?? spec.crc)];
            if (!file) throw Error('No local media match for ' + spec.filename);
            await fs.mkdir(this.dynamicDirectory, { recursive: true });
            // Another chapter may already be streaming this verified cache
            // entry. Never truncate its file descriptor during a parallel retry.
            const target = path.join(this.dynamicDirectory, spec.key);
            const partial =
              target +
              '.' +
              process.getBuiltinModule('crypto').randomUUID() +
              '.tmp';
            try {
              await fs.copyFile(file, partial);
              signal.throwIfAborted();
              await fs.rename(partial, target);
            } finally {
              await fs.rm(partial, { force: true });
            }
          }
          return load.call(this, spec, signal);
        };
        const fetchOnline = globalThis.fetch;
        globalThis.fetch = (url, ...args) => {
          if (
            !approved.has(String(url)) &&
            !/\/AMB_[a-z0-9_]+\.ogg$/i.test(String(url)) &&
            !/\/(VOC[^/]*|SFX|Voice)\//i.test(String(url)) &&
            /\/bgm\/|\.(ogg|mp4|webm|mp3)($|\?)/i.test(
              decodeURIComponent(String(url)),
            )
          )
            throw Error('External soundtrack disabled');
          return fetchOnline(url, ...args);
        };
      },
      { tracks, videos },
    );
}
