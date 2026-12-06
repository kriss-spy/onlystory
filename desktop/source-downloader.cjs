const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

async function hashFile(file, signal) {
  const hash = createHash('sha256');
  let bytes = 0;
  const stream = createReadStream(file);
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      bytes += chunk.byteLength;
      hash.update(chunk);
    }
  } finally {
    stream.destroy();
  }
  return { bytes, sha256: hash.digest('hex') };
}

class SourceDownloader {
  constructor(directory, inputs) {
    this.directory = directory;
    // Chapter recipes use a subset of one shared source manifest. IDs must not
    // depend on a source's position inside the selected chapter's input list.
    this.inputs = new Map();
    for (const input of inputs) {
      if (
        !Number.isSafeInteger(input.id) ||
        input.id < 0 ||
        this.inputs.has(input.id)
      )
        throw Error('Invalid or duplicate original file ID.');
      this.inputs.set(input.id, input);
    }
    this.pending = new Map();
    this.verified = new Map();
    this.controller = new AbortController();
  }
  cancel() {
    this.controller.abort();
    this.pending.clear();
    this.controller = new AbortController();
  }
  ensure(id) {
    if (!Number.isSafeInteger(id) || !this.inputs.has(id))
      return Promise.reject(Error('Unknown original file.'));
    if (this.pending.has(id)) return this.pending.get(id);
    const signal = this.controller.signal;
    const job = this.loadFile(this.inputs.get(id), signal).finally(() => {
      if (this.pending.get(id) === job) this.pending.delete(id);
    });
    this.pending.set(id, job);
    return job;
  }
  async read(id) {
    const signal = this.controller.signal;
    const ensured = await this.ensure(id);
    signal.throwIfAborted();
    const body = await fs.readFile(ensured.file);
    signal.throwIfAborted();
    return new Uint8Array(body);
  }
  getVerifiedFile(id) {
    if (!Number.isSafeInteger(id) || !this.inputs.has(id)) return null;
    const input = this.inputs.get(id);
    if (!this.verified.has(input.sha256)) return null;
    return {
      file: path.join(this.directory, input.sha256),
      bytes: input.bytes,
      sha256: input.sha256,
      filename: input.filename,
    };
  }
  async loadFile(input, signal) {
    signal.throwIfAborted();
    if (
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !input.url.startsWith('https://') ||
      !Number.isSafeInteger(input.bytes) ||
      input.bytes <= 0
    )
      throw Error('Invalid pinned source.');
    await fs.mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, input.sha256);
    try {
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size === input.bytes) {
        const cached = this.verified.get(input.sha256);
        if (
          cached &&
          cached.size === stat.size &&
          cached.mtimeMs === stat.mtimeMs
        ) {
          signal.throwIfAborted();
          return {
            file,
            bytes: input.bytes,
            sha256: input.sha256,
            filename: input.filename,
            verified: true,
          };
        }
        const checked = await hashFile(file, signal);
        if (checked.bytes === input.bytes && checked.sha256 === input.sha256) {
          this.verified.set(input.sha256, {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
          signal.throwIfAborted();
          return {
            file,
            bytes: input.bytes,
            sha256: input.sha256,
            filename: input.filename,
            verified: true,
          };
        }
      }
      this.verified.delete(input.sha256);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      this.verified.delete(input.sha256);
    }
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const partial = file + '.' + randomUUID() + '.part';
      try {
        const response = await fetch(input.url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
        });
        if (!response.ok)
          throw Error(`Source returned HTTP ${response.status}`);
        if (!response.body) throw Error('Source returned an empty body');
        // Large shared Unity packs go straight to disk. Bound untrusted source
        // responses by the pinned length and publish only after hashing them.
        const handle = await fs.open(partial, 'wx');
        const hash = createHash('sha256');
        let bytes = 0;
        try {
          for await (const chunk of response.body) {
            signal.throwIfAborted();
            bytes += chunk.byteLength;
            if (bytes > input.bytes) throw Error('Original checksum mismatch');
            hash.update(chunk);
            await handle.writeFile(chunk);
          }
        } finally {
          await handle.close();
        }
        signal.throwIfAborted();
        if (bytes !== input.bytes || hash.digest('hex') !== input.sha256)
          throw Error('Original checksum mismatch');
        signal.throwIfAborted();
        await fs.rename(partial, file);
        const stat = await fs.stat(file);
        this.verified.set(input.sha256, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
        return {
          file,
          bytes: input.bytes,
          sha256: input.sha256,
          filename: input.filename,
          verified: true,
        };
      } catch (error) {
        last = error;
        await fs.rm(partial, { force: true });
        signal.throwIfAborted();
      }
    }
    throw Error(
      `${input.filename}: ${last?.message || 'Download failed'}. Retry to reuse verified files.`,
    );
  }
}
module.exports = { SourceDownloader };
