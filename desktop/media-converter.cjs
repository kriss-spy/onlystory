const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');

// The generic converter accepts only packaged conversion recipes. Extracted
// ZIP members are hash-pinned independently from their original archive bytes.
class MediaConverter {
  constructor(directory, descriptors, executable, options = {}) {
    this.directory = directory;
    this.executable = executable;
    this.pending = new Map();
    this.controller = new AbortController();
    this.descriptors = new Map();
    const cpuCount =
      typeof os.availableParallelism === 'function'
        ? os.availableParallelism()
        : os.cpus().length || 2;
    this.maxConcurrent = Math.max(
      1,
      Number.isSafeInteger(options.maxConcurrent)
        ? options.maxConcurrent
        : Math.min(2, Math.max(1, Math.floor(cpuCount / 2))),
    );
    this.threads = Math.max(
      1,
      Number.isSafeInteger(options.threads) ? options.threads : 2,
    );
    this.activeJobs = 0;
    this.waitQueue = [];
    for (const descriptor of descriptors) {
      if (
        typeof descriptor.id !== 'string' ||
        this.descriptors.has(descriptor.id) ||
        !['video', 'concat-audio'].includes(descriptor.kind) ||
        !Array.isArray(descriptor.inputs) ||
        descriptor.inputs.length < 1 ||
        descriptor.inputs.length > 16 ||
        descriptor.inputs.some(
          (input) =>
            !Number.isSafeInteger(input.bytes) ||
            input.bytes <= 0 ||
            !/^[a-f0-9]{64}$/.test(input.sha256),
        ) ||
        (descriptor.kind === 'video' && descriptor.inputs.length > 2)
      )
        throw Error('Invalid native media recipe.');
      this.descriptors.set(descriptor.id, descriptor);
    }
  }
  cancel() {
    this.controller.abort();
    this.pending.clear();
    this.controller = new AbortController();
  }
  async acquireSlot(signal) {
    signal.throwIfAborted();
    if (this.activeJobs < this.maxConcurrent) {
      this.activeJobs++;
      return () => this.releaseSlot();
    }
    await new Promise((resolve, reject) => {
      const entry = {
        resolve: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const index = this.waitQueue.indexOf(entry);
        if (index >= 0) this.waitQueue.splice(index, 1);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      this.waitQueue.push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return () => this.releaseSlot();
  }
  releaseSlot() {
    const next = this.waitQueue.shift();
    if (next) next.resolve();
    else this.activeJobs = Math.max(0, this.activeJobs - 1);
  }
  read(id, inputs) {
    const descriptor = this.descriptors.get(id);
    if (!descriptor) return Promise.reject(Error('Unknown media conversion.'));
    if (
      !Array.isArray(inputs) ||
      inputs.length !== descriptor.inputs.length ||
      inputs.some(
        (bytes, index) =>
          !(bytes instanceof Uint8Array) ||
          bytes.byteLength !== descriptor.inputs[index].bytes ||
          createHash('sha256').update(bytes).digest('hex') !==
            descriptor.inputs[index].sha256,
      )
    )
      return Promise.reject(Error('Media conversion input checksum mismatch.'));
    if (this.pending.has(id)) return this.pending.get(id);
    const job = this.convert(
      descriptor,
      inputs,
      this.controller.signal,
    ).finally(() => {
      if (this.pending.get(id) === job) this.pending.delete(id);
    });
    this.pending.set(id, job);
    return job;
  }
  async convertBaVisual(bytes, verified) {
    // Recheck the renderer payload against an original already verified by
    // the main process. The renderer cannot specify paths, codecs or flags.
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length < 16 ||
      bytes.length > 256 * 1024 * 1024
    )
      throw Error('Invalid BA movie size.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const matches = [...verified.values()].some(
      (entry) =>
        entry.sha256 === sha256 &&
        entry.size === bytes.length &&
        /\.mp4$/i.test(entry.filename),
    );
    if (!matches) throw Error('Unverified BA movie.');
    const header = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      Math.min(bytes.length, 4096),
    );
    // Global uses a .mp4 suffix even on WebM originals.
    const format =
      header.readUInt32BE(0) === 0x1a45dfa3
        ? 'matroska'
        : header.toString('ascii', 4, 8) === 'ftyp'
          ? 'mov'
          : undefined;
    if (!format) throw Error('Invalid BA movie container.');
    const key = 'ba-visual:' + sha256;
    if (this.pending.has(key)) return this.pending.get(key);
    const descriptor = {
      kind: 'ba-visual',
      format,
      copy: format === 'matroska' && header.includes('V_VP9'),
      inputs: [{ sha256 }],
    };
    const job = this.convert(
      descriptor,
      [bytes],
      this.controller.signal,
    ).finally(() => {
      if (this.pending.get(key) === job) this.pending.delete(key);
    });
    this.pending.set(key, job);
    return job;
  }
  async convert(descriptor, inputs, signal) {
    signal.throwIfAborted();
    await fs.mkdir(this.directory, { recursive: true });
    const key = createHash('sha256')
      .update(
        JSON.stringify({
          version: 1,
          kind: descriptor.kind,
          inputs: descriptor.inputs.map((input) => input.sha256),
        }),
      )
      .digest('hex');
    const file = path.join(this.directory, key);
    const hashFile = file + '.sha256';
    try {
      const [bytes, hash] = await Promise.all([
        fs.readFile(file),
        fs.readFile(hashFile, 'utf8'),
      ]);
      if (createHash('sha256').update(bytes).digest('hex') === hash) {
        signal.throwIfAborted();
        return new Uint8Array(bytes);
      }
    } catch (error) {
      if (error.name === 'AbortError') throw error;
    }
    const release = await this.acquireSlot(signal);
    let work;
    try {
      signal.throwIfAborted();
      work = await fs.mkdtemp(path.join(this.directory, 'convert-'));
      for (let index = 0; index < descriptor.inputs.length; index++) {
        signal.throwIfAborted();
        await fs.writeFile(path.join(work, `input-${index}`), inputs[index]);
      }
      const threadCount = String(this.threads);
      const args = ['-v', 'error', '-nostdin', '-y'];
      const output =
        descriptor.kind === 'concat-audio' ? 'output.ogg' : 'output.mp4';
      if (descriptor.kind === 'ba-visual') {
        // Preserve VP9 without decoding it. JP HEVC needs H.264 for systems
        // without a hardware decoder. Limit per-job CPU for parallel installs.
        args.push(
          '-protocol_whitelist',
          'file',
          '-f',
          descriptor.format,
          '-threads',
          threadCount,
          '-i',
          'input-0',
          '-map',
          '0:v:0',
          '-an',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-c:v',
          ...(descriptor.copy
            ? ['copy']
            : [
                'libx264',
                '-threads',
                threadCount,
                '-preset',
                'veryfast',
                '-crf',
                '18',
                '-pix_fmt',
                'yuv420p',
              ]),
          '-movflags',
          '+faststart',
        );
      } else if (descriptor.kind === 'video') {
        args.push('-threads', threadCount, '-i', 'input-0');
        if (descriptor.inputs.length === 2)
          args.push('-i', 'input-1', '-map', '0:v:0', '-map', '1:a:0');
        else args.push('-map', '0:v:0', '-map', '0:a?');
        args.push(
          '-c:v',
          'libx264',
          '-threads',
          threadCount,
          '-preset',
          'veryfast',
          '-crf',
          '18',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
        );
      } else {
        await fs.writeFile(
          path.join(work, 'inputs.txt'),
          descriptor.inputs
            .map((_id, index) => `file 'input-${index}'`)
            .join('\n'),
        );
        args.push(
          '-f',
          'concat',
          '-safe',
          '1',
          '-i',
          'inputs.txt',
          '-c:a',
          'libvorbis',
          '-q:a',
          '5',
        );
      }
      args.push(output);
      await new Promise((resolve, reject) => {
        let stderr = '';
        let failed;
        const child = spawn(this.executable, args, {
          cwd: work,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          signal,
        });
        const timer = setTimeout(() => child.kill(), 1800000);
        timer.unref();
        child.stderr.on('data', (chunk) => {
          stderr = (stderr + chunk.toString()).slice(-4096);
        });
        child.once('error', (error) => {
          failed = error;
          clearTimeout(timer);
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          code === 0 && !failed
            ? resolve()
            : reject(
                failed ||
                  Error(`Media conversion failed: ${stderr || `exit ${code}`}`),
              );
        });
      });
      signal.throwIfAborted();
      const bytes = await fs.readFile(path.join(work, output));
      if (!bytes.length)
        throw Error('Media conversion produced an empty file.');
      // Live movies already have a verified installation cache. Avoid
      // retaining a second copy after deleting the story.
      if (descriptor.kind === 'ba-visual') return new Uint8Array(bytes);
      const hash = createHash('sha256').update(bytes).digest('hex');
      await fs.rename(path.join(work, output), file);
      await fs.writeFile(hashFile, hash);
      return new Uint8Array(bytes);
    } finally {
      release();
      if (work) await fs.rm(work, { recursive: true, force: true });
    }
  }
  convertAudio(format, bytes) {
    if (!['hca', 'adx'].includes(format))
      return Promise.reject(Error(`Unsupported audio format: ${format}`));
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16)
      return Promise.reject(Error('Invalid audio conversion input.'));
    if (bytes.byteLength > 32 * 1024 * 1024)
      return Promise.reject(
        Error('Audio conversion input exceeds size limit.'),
      );
    if (
      format === 'hca' &&
      !(
        (bytes[0] & 0x7f) === 0x48 &&
        (bytes[1] & 0x7f) === 0x43 &&
        (bytes[2] & 0x7f) === 0x41 &&
        bytes[3] === 0x00
      )
    )
      return Promise.reject(Error('Invalid HCA header.'));
    if (format === 'adx' && !(bytes[0] === 0x80 && bytes[1] === 0x00))
      return Promise.reject(Error('Invalid ADX header.'));
    const inputHash = createHash('sha256').update(bytes).digest('hex');
    const pendingKey = `audio:${format}:${inputHash}`;
    if (this.pending.has(pendingKey)) return this.pending.get(pendingKey);
    const job = this.runAudioConvert(
      format,
      bytes,
      inputHash,
      this.controller.signal,
    ).finally(() => {
      if (this.pending.get(pendingKey) === job) this.pending.delete(pendingKey);
    });
    this.pending.set(pendingKey, job);
    return job;
  }
  async runAudioConvert(format, inputBytes, inputHash, signal) {
    signal.throwIfAborted();
    await fs.mkdir(this.directory, { recursive: true });
    const key = createHash('sha256')
      .update(
        JSON.stringify({ version: 1, kind: 'cri-audio', format, inputHash }),
      )
      .digest('hex');
    const file = path.join(this.directory, key);
    const hashFile = file + '.sha256';
    try {
      const [cached, hash] = await Promise.all([
        fs.readFile(file),
        fs.readFile(hashFile, 'utf8'),
      ]);
      if (createHash('sha256').update(cached).digest('hex') === hash) {
        signal.throwIfAborted();
        return new Uint8Array(cached);
      }
    } catch (error) {
      if (error.name === 'AbortError') throw error;
    }
    const release = await this.acquireSlot(signal);
    let work;
    try {
      signal.throwIfAborted();
      work = await fs.mkdtemp(path.join(this.directory, 'audio-'));
      const inputName = `input.${format}`;
      const outputName = 'output.ogg';
      await fs.writeFile(path.join(work, inputName), inputBytes);
      const args = [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-threads',
        String(this.threads),
        '-i',
        inputName,
        '-c:a',
        'libvorbis',
        '-q:a',
        '5',
        outputName,
      ];
      await new Promise((resolve, reject) => {
        let stderr = '';
        let failed;
        const child = spawn(this.executable, args, {
          cwd: work,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          signal,
        });
        const timer = setTimeout(() => child.kill(), 300000);
        timer.unref();
        child.stderr.on('data', (chunk) => {
          stderr = (stderr + chunk.toString()).slice(-4096);
        });
        child.once('error', (error) => {
          failed = error;
          clearTimeout(timer);
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          code === 0 && !failed
            ? resolve()
            : reject(
                failed ||
                  Error(`Audio conversion failed: ${stderr || `exit ${code}`}`),
              );
        });
      });
      signal.throwIfAborted();
      const bytes = await fs.readFile(path.join(work, outputName));
      if (!bytes.length)
        throw Error('Audio conversion produced an empty file.');
      const hash = createHash('sha256').update(bytes).digest('hex');
      await fs.rename(path.join(work, outputName), file);
      await fs.writeFile(hashFile, hash);
      return new Uint8Array(bytes);
    } finally {
      release();
      if (work) await fs.rm(work, { recursive: true, force: true });
    }
  }
}
module.exports = { MediaConverter };
