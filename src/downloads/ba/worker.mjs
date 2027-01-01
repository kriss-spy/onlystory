// Process only the pinned original files supplied by the user or desktop downloader.
import {
  ZipReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  configure,
} from '@zip.js/zip.js';
import { load } from 'unity-asset-reader';
import {
  decodeImage,
  decodeTexture2D,
  initTexture,
} from 'unity-asset-reader-texture';
import { compileStory } from '../../../scripts/ba-story.mjs';
import { addChineseCaptions } from '../../playback/ba/cutscene.ts';
import {
  localizeBaChapter,
  localizeBaChinese,
} from '../../../scripts/ba-localization.mjs';
import { compileBaScenes } from '../../../scripts/ba-scenes.mjs';
import { assertBaAssets } from './completeness.ts';
import { reconcileLiveAudio } from '../../playback/ba/live-media.ts';
import { canonicalBaScript } from '../../playback/ba/script.ts';
import setupsBase64 from './vorbis/setups.json';
import { fsbAudio } from './fsb-audio.mjs';
import { exportDatabaseChapter } from './database.mjs';
import { cachedDatabaseChapter } from './source-cache.mjs';
import {
  inspectBaOutputs,
  recordOutput,
  sha256 as sha,
} from './output-cache.mjs';
import { encodePng } from './png.mjs';
import { extractLiveSpine, backgroundAnimation } from './live-spine.ts';

configure({ useWebWorkers: false });

// Nexon lists raw Unity bundles. Expose that one verified file under its
// original name to the same pooled and serial extraction paths as JP ZIPs.
function openBundle(input, bytes) {
  if (input.md5 && input.filename.endsWith('.bundle')) {
    return {
      getEntries: async () => [
        { filename: input.filename, getData: async () => bytes.slice() },
      ],
      close: async () => {},
    };
  }
  return new ZipReader(new Uint8ArrayReader(bytes));
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const utf8 = (s) => utf8Encoder.encode(s);

let cachedSetups = null;
function getVorbisSetups() {
  if (!cachedSetups) {
    cachedSetups = Object.fromEntries(
      Object.entries(setupsBase64).map(([id, base64]) => [
        id,
        Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
      ]),
    );
  }
  return cachedSetups;
}

let textureInitPromise = null;
function ensureTextureInit() {
  if (!textureInitPromise) {
    const base =
      typeof self !== 'undefined' && self.location?.href
        ? self.location.href
        : 'http://localhost/';
    textureInitPromise = initTexture({
      wasmPath: new URL('/vendor/texture2ddecoder', base).href,
    }).catch((error) => {
      textureInitPromise = null;
      throw error;
    });
  }
  return textureInitPromise;
}

function emit(message, transfer) {
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    if (transfer?.length) self.postMessage(message, transfer);
    else self.postMessage(message);
  }
}

const conversions = new Map();
const poolTasks = new Map();

async function nativeConvert(output, inputs, jobId) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    conversions.set(id, { resolve, reject });
    emit(
      {
        type: 'convert',
        jobId,
        id,
        output: output.url,
        visualOnly: output.visualOnly,
        catalogVisual: output.catalogVisual,
        kind: output.kind === 'audio' ? 'concat-audio' : output.kind,
        inputs: inputs.map((bytes, i) => ({
          bytes,
          name: `input-${i}${output.kind === 'video' && i === 0 ? '.mp4' : '.ogg'}`,
        })),
      },
      inputs.map((bytes) => bytes.buffer),
    );
  });
}

async function dispatchPoolTask(task, transfer, jobId) {
  const taskId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    poolTasks.set(taskId, { resolve, reject });
    emit({ type: 'pool-task', jobId, taskId, task }, transfer);
  });
}

async function writeVerifiedOutput(
  media,
  output,
  bytes,
  type,
  onWritten,
  tolerant = false,
) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hash = await sha(buf);
  if (
    ['copy', 'text', 'license'].includes(output.kind) &&
    output.sha256 &&
    !tolerant &&
    hash !== output.sha256
  )
    throw Error(`Output checksum mismatch: ${output.url}`);
  onWritten?.(output.url);
  await media.put(
    output.url,
    new Response(buf, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(buf.byteLength),
      },
    }),
  );
  return { url: output.url, bytes: buf.byteLength, sha256: hash };
}

export async function processBundle({
  payload,
  targets,
  encodeTexture,
  onWritten,
  onOutputDone,
  tolerant = false,
}) {
  const media = await caches.open('onlystory.media.v1');
  const produced = [];
  const audio = [];
  const writtenKeys = [];
  const diagnostics = [];
  const trackWritten = (url) => {
    writtenKeys.push(url);
    onWritten?.(url);
  };
  try {
    if (targets.every((o) => o.kind === 'copy')) {
      for (const output of targets) {
        const file = await writeVerifiedOutput(
          media,
          output,
          payload,
          output.mime ?? 'audio/ogg',
          trackWritten,
          tolerant,
        );
        produced.push(file);
        onOutputDone?.(file);
      }
      return { produced, audio, writtenKeys, diagnostics };
    }

    const needsTexture = targets.some(
      (o) => o.kind !== 'text' && o.kind !== 'vorbis',
    );
    if (needsTexture) await ensureTextureInit();
    const setups = targets.some((o) => o.kind === 'vorbis')
      ? getVorbisSetups()
      : null;

    const env = load(payload);
    const decoded = new Map();
    // Read the current NGUI atlas layout. Only the pinned member may fall
    // back to published crop rectangles if its type tree is unavailable.
    const sprites = targets.some((o) => o.sprite)
      ? [...env.assets('MonoBehaviour')].find((a) => a.name === 'Emoji')?.data
          .fields?.mSprites
      : undefined;
    const textureJobs = [];

    for (const output of targets) {
      const type =
        output.kind === 'text'
          ? 'TextAsset'
          : output.kind === 'vorbis'
            ? 'AudioClip'
            : 'Texture2D';
      const asset = [...env.assets(type)].find((a) =>
        output.pathId
          ? String(a.pathId) === String(output.pathId)
          : a.name === output.name,
      );
      if (!asset) {
        if (tolerant) {
          diagnostics.push({
            code: 'missing-bundle-asset',
            detail: `Missing ${type} ${output.name}`,
          });
          continue;
        }
        throw Error(`Missing ${type} ${output.name}`);
      }
      if (output.kind === 'text') {
        const file = await writeVerifiedOutput(
          media,
          output,
          asset.data.bytes,
          'application/octet-stream',
          trackWritten,
          tolerant,
        );
        produced.push(file);
        onOutputDone?.(file);
      } else if (output.kind === 'vorbis') {
        let converted;
        try {
          converted = fsbAudio(asset.data.audioData, setups);
        } catch (error) {
          if (!tolerant) throw error;
          diagnostics.push({
            code: 'unsupported-sound',
            detail: output.name + ': ' + error.message,
          });
          continue;
        }
        audio.push({
          url: output.url,
          frames: converted.frames,
          channels: converted.channels,
          frequency: converted.frequency,
          setupId: converted.setupId,
        });
        const file = await writeVerifiedOutput(
          media,
          output,
          converted.bytes,
          converted.mime,
          trackWritten,
          tolerant,
        );
        produced.push(file);
        onOutputDone?.(file);
      } else {
        if (!decoded.has(output.name))
          decoded.set(output.name, await decodeImage(asset));
        const image = decoded.get(output.name);
        let rgba = image.rgba,
          width = image.width,
          height = image.height;
        const c = output.sprite
          ? (sprites?.find((s) => s.name === output.sprite) ?? output.crop)
          : output.crop;
        if (output.sprite && !c) {
          if (!tolerant)
            throw Error('Missing emotion sprite: ' + output.sprite);
          diagnostics.push({
            code: 'missing-emotion-sprite',
            detail: 'Missing BA emotion sprite: ' + output.sprite,
          });
          continue;
        }
        if (c) {
          if (
            ![c.x, c.y, c.width, c.height].every(Number.isSafeInteger) ||
            c.x < 0 ||
            c.y < 0 ||
            c.width <= 0 ||
            c.height <= 0 ||
            c.x + c.width > image.width ||
            c.y + c.height > image.height
          )
            throw Error('Invalid texture crop: ' + output.url);
          width = c.width;
          height = c.height;
          rgba = new Uint8Array(width * height * 4);
          for (let y = 0; y < height; y++)
            rgba.set(
              image.rgba.subarray(
                ((c.y + y) * image.width + c.x) * 4,
                ((c.y + y) * image.width + c.x + width) * 4,
              ),
              y * width * 4,
            );
        }
        if (
          !tolerant &&
          (width !== output.width ||
            height !== output.height ||
            (await sha(rgba)) !== output.rgbaSha256)
        )
          throw Error(`Decoded pixels differ: ${output.url}`);
        textureJobs.push({ output, rgba, width, height });
      }
    }

    if (textureJobs.length) {
      const canParallelEncode =
        typeof encodeTexture === 'function' && textureJobs.length > 1;
      const encodeAndPut = async ({ output, rgba, width, height }) => {
        let pngBytes;
        let hash;
        if (canParallelEncode) {
          const encoded = await encodeTexture(rgba, width, height);
          pngBytes = encoded.png;
          hash = encoded.sha256;
        } else {
          pngBytes = await encodePng(rgba, width, height);
          hash = await sha(pngBytes);
        }
        trackWritten(output.url);
        await media.put(
          output.url,
          new Response(pngBytes, {
            headers: {
              'Content-Type': 'image/png',
              'Content-Length': String(pngBytes.byteLength),
            },
          }),
        );
        const file = {
          url: output.url,
          bytes: pngBytes.byteLength,
          sha256: hash,
        };
        produced.push(file);
        onOutputDone?.(file);
      };
      if (canParallelEncode) {
        await Promise.all(textureJobs.map(encodeAndPut));
      } else {
        for (const job of textureJobs) await encodeAndPut(job);
      }
    }
    return { produced, audio, writtenKeys, diagnostics };
  } catch (error) {
    if (writtenKeys.length) {
      await Promise.allSettled(writtenKeys.map((url) => media.delete(url)));
    }
    throw error;
  }
}

async function resolveInputBytes(entry, spec, tolerant = false) {
  // Trusted Desktop-verified URL input: stream directly from local loopback server.
  if (
    entry &&
    typeof entry === 'object' &&
    entry.verified === true &&
    typeof entry.url === 'string'
  ) {
    if (spec.sha256 && entry.sha256 && entry.sha256 !== spec.sha256)
      throw Error(`Original checksum mismatch: ${spec.filename}`);
    const response = await fetch(entry.url, { cache: 'no-store' });
    if (!response.ok)
      throw Error(`Original file unavailable: ${spec.filename}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (spec.bytes && bytes.byteLength !== spec.bytes)
      throw Error(`Original checksum mismatch: ${spec.filename}`);
    return bytes;
  }
  // Trusted Desktop-verified Uint8Array transferred over IPC: skip redundant SHA-256.
  if (
    entry &&
    typeof entry === 'object' &&
    entry.verified === true &&
    entry.buffer instanceof Uint8Array
  ) {
    if (
      (spec.bytes && entry.buffer.byteLength !== spec.bytes) ||
      (spec.sha256 && entry.sha256 && entry.sha256 !== spec.sha256)
    )
      throw Error(`Original checksum mismatch: ${spec.filename}`);
    return entry.buffer;
  }
  // Untrusted File/Blob or raw Uint8Array: always verify full SHA-256 unless dynamic/tolerant without pinned sha256.
  const bytes =
    entry instanceof Uint8Array
      ? entry
      : entry?.buffer instanceof Uint8Array
        ? entry.buffer
        : new Uint8Array(await entry.arrayBuffer());
  if (
    (!tolerant || spec.sha256) &&
    ((spec.bytes && bytes.byteLength !== spec.bytes) ||
      (spec.sha256 && (await sha(bytes)) !== spec.sha256))
  )
    throw Error(`Original checksum mismatch: ${spec.filename}`);
  return bytes;
}

function findInputEntry(files, spec) {
  return files.find((f) => {
    if (!f) return false;
    if (typeof f.id === 'number') return f.id === spec.id;
    const name = f.name ?? f.filename;
    const size = f.size ?? f.bytes ?? f.buffer?.byteLength;
    return name === spec.filename && size === spec.bytes;
  });
}

async function mapBounded(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index], index);
      }
    }),
  );
  return results;
}

export async function run({
  jobId,
  recipe,
  files,
  preverifiedReused,
  unavailableInputs,
  parallelWorkers = 1,
  lazyOriginals = false,
  tolerant: tolerantOption,
  onProgress,
  onWritten,
  runPoolTask,
}) {
  const tolerant = tolerantOption === true || recipe?.tolerant === true;
  const diagnostics = [];
  if (![1, 2].includes(recipe.version) || !Number.isSafeInteger(recipe.group))
    throw Error('Unsupported BA import recipe');
  const started = performance.now();
  const originals = new Map();
  const report = (message, done, total) => {
    if (onProgress) onProgress(message, done, total);
    else emit({ type: 'progress', jobId, message, done, total });
  };
  const notifyWritten = (url) => {
    if (onWritten) onWritten(url);
    else if (jobId) emit({ type: 'written', jobId, url });
  };

  const [cachedSource, cachedEnglish] = await Promise.all([
    recipe.source ? cachedDatabaseChapter(recipe.group, recipe.source) : null,
    recipe.localization
      ? cachedDatabaseChapter(recipe.group, recipe.localization)
      : null,
  ]);

  const reused = new Map();
  if (Array.isArray(preverifiedReused)) {
    for (const file of preverifiedReused) reused.set(file.url, file);
  } else {
    const inspected = await inspectBaOutputs(recipe);
    for (const file of inspected.reusedFiles) reused.set(file.url, file);
  }

  // A sibling may have committed a verified output while this chapter
  // waited for extraction. Prefer it over either fallback.
  const omitted = new Set();
  const musicGaps = [];
  if (unavailableInputs?.size) {
    const outputs = recipe.outputs.filter((output) => {
      if (
        output.kind !== 'copy' ||
        !unavailableInputs.has(output.input) ||
        reused.has(output.url)
      )
        return true;
      const input = recipe.inputs.find((item) => item.id === output.input);
      if (input?.musicFallback) {
        if (
          !input.musicFallback.every(
            (gap) => recipe.assets.music[gap.value]?.url === output.url,
          )
        )
          return true;
        musicGaps.push(...input.musicFallback);
      } else omitted.add(output.url);
      return false;
    });
    recipe = { ...recipe, outputs };
  }

  const needed = new Set(
    recipe.source
      ? cachedSource
        ? []
        : [recipe.source.input]
      : [recipe.story, recipe.characters],
  );
  const pendingOutputs = recipe.outputs.filter((o) => !reused.has(o.url));
  if (recipe.localization && !cachedEnglish)
    needed.add(recipe.localization.input);
  for (const output of pendingOutputs) {
    if (output.input != null) needed.add(output.input);
    if (output.soundInput != null) needed.add(output.soundInput);
    for (const part of output.parts ?? []) needed.add(part.input);
  }

  const models = recipe.inlineSource ? (recipe.models ?? []) : [];
  const liveTotal = recipe.inlineSource
    ? recipe.inputs.length + recipe.outputs.length + models.length
    : 0;
  for (const model of models)
    for (const part of model.parts) needed.add(part.input);
  const requiredSpecs = recipe.inputs.filter((i) => needed.has(i.id));
  let checkedCount = 0;
  await mapBounded(requiredSpecs, 4, async (spec) => {
    const entry = findInputEntry(files, spec);
    if (!entry) {
      if (tolerant) {
        diagnostics.push({
          code: 'missing-input-file',
          detail: `Missing optional input ${spec.filename}`,
        });
        return;
      }
      throw Error(
        `Select the original file ${spec.filename} (${spec.bytes} bytes)`,
      );
    }
    // Keep verified Android files on disk until the decoder needs this input.
    // In particular the JP and global databases need not coexist in the heap.
    if (lazyOriginals && entry.verified && entry.url) {
      originals.set(spec.id, () => resolveInputBytes(entry, spec, tolerant));
    } else {
      originals.set(spec.id, await resolveInputBytes(entry, spec, tolerant));
    }
    checkedCount++;
    report(
      'Checking original files',
      checkedCount,
      liveTotal || recipe.inputs.length,
    );
  });

  const media = await caches.open('onlystory.media.v1');
  const produced = [...reused.values()];
  const audio = [];
  const writtenKeys = [];
  const trackWritten = (url) => {
    writtenKeys.push(url);
    notifyWritten(url);
  };

  const poolRunner =
    runPoolTask ??
    (parallelWorkers > 1
      ? (task, transfer) => dispatchPoolTask(task, transfer, jobId)
      : null);

  async function loadOriginal(id) {
    const value = originals.get(id);
    return typeof value === 'function' ? value() : value;
  }

  async function originalBytes(part) {
    const raw = await loadOriginal(part.input);
    if (!raw) throw Error(`Missing original input ${part.input}`);
    if (!part.member) return raw.slice();
    const zip = openBundle(
      recipe.inputs.find((i) => i.id === part.input),
      raw,
    );
    try {
      const entry = (await zip.getEntries()).find(
        (e) => e.filename === part.member,
      );
      if (!entry) throw Error(`Missing original ZIP member ${part.member}`);
      return await entry.getData(new Uint8ArrayWriter(), {
        password:
          part.password ??
          recipe.inputs.find((i) => i.id === part.input)?.password,
      });
    } finally {
      await zip.close();
    }
  }

  async function putDirect(output, bytes, type) {
    if (!bytes) {
      if (tolerant) {
        diagnostics.push({
          code: 'missing-media-output',
          detail: `Skipped missing media output ${output.url}`,
        });
        return;
      }
      throw Error(`Missing original input for ${output.url}`);
    }
    const file = await writeVerifiedOutput(
      media,
      output,
      bytes,
      type,
      trackWritten,
      tolerant,
    );
    produced.push(file);
    report(
      'Importing story media',
      (liveTotal ? recipe.inputs.length : 0) + produced.length,
      liveTotal || recipe.outputs.length,
    );
  }

  try {
    // 1. Native conversions, direct copies, and license outputs.
    for (const output of pendingOutputs) {
      if (
        output.kind === 'video' ||
        output.kind === 'concat-audio' ||
        output.kind === 'audio'
      )
        await putDirect(
          output,
          await nativeConvert(
            recipe.requireComplete &&
              output.kind === 'video' &&
              output.soundInput != null
              ? { ...output, catalogVisual: true }
              : output,
            await Promise.all(
              (
                output.parts ?? [
                  { input: output.input },
                  ...(output.soundInput == null
                    ? []
                    : [{ input: output.soundInput }]),
                ]
              ).map(originalBytes),
            ),
            jobId,
          ),
          output.kind === 'video' ? 'video/mp4' : 'audio/ogg',
        );
      if (output.kind === 'copy' && !output.member)
        await putDirect(
          output,
          await loadOriginal(output.input),
          /\.ogg$/.test(output.url)
            ? 'audio/ogg'
            : /\.png$/.test(output.url)
              ? 'image/png'
              : 'image/jpeg',
        );
      if (output.kind === 'license')
        await putDirect(output, utf8(recipe.licenseText), 'text/plain');
    }

    // 2. Collect all pending ZIP member bundles and process them in parallel
    // across the persistent worker pool when available.
    const bundleInputs = recipe.inputs.filter((a) =>
      pendingOutputs.some((o) => o.input === a.id && o.member),
    );
    const bundleCount = new Set(
      pendingOutputs
        .filter((o) => o.member)
        .map((o) => `${o.input}:${o.member}`),
    ).size;

    const useBundlePool = !!poolRunner && bundleCount > 1;
    const useTexturePool = !!poolRunner && !useBundlePool;
    const encodeTextureViaPool = useTexturePool
      ? async (rgba, width, height) => {
          const copy =
            rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength
              ? rgba
              : rgba.slice();
          return poolRunner(
            { type: 'encode-texture', rgba: copy, width, height },
            [copy.buffer],
          );
        }
      : null;

    if (useBundlePool) {
      const inFlight = new Set();
      const maxInFlight = Math.max(2, parallelWorkers);
      let firstError = null;
      const runBundle = async (payload, targets) => {
        const transferPayload =
          payload.byteOffset === 0 &&
          payload.byteLength === payload.buffer.byteLength
            ? payload
            : payload.slice();
        const res = await poolRunner(
          {
            type: 'process-bundle',
            payload: transferPayload,
            targets,
            tolerant,
          },
          [transferPayload.buffer],
        );
        for (const key of res.writtenKeys ?? []) trackWritten(key);
        for (const item of res.audio ?? []) audio.push(item);
        for (const file of res.produced ?? []) produced.push(file);
        for (const diag of res.diagnostics ?? []) diagnostics.push(diag);
        report('Importing story media', produced.length, recipe.outputs.length);
      };

      for (const input of bundleInputs) {
        if (firstError) break;
        const rawArchive = await loadOriginal(input.id);
        if (!rawArchive) {
          if (tolerant) {
            diagnostics.push({
              code: 'missing-bundle-archive',
              detail: `Missing bundle archive ${input.filename}`,
            });
            continue;
          }
          throw Error(`Missing original input ${input.id}`);
        }
        const zip = openBundle(input, rawArchive);
        try {
          const entries = await zip.getEntries();
          const entryByName = new Map(entries.map((e) => [e.filename, e]));
          const members = [
            ...new Set(
              pendingOutputs
                .filter((a) => a.input === input.id && a.member)
                .map((a) => a.member),
            ),
          ];
          for (const member of members) {
            if (firstError) break;
            const entry = entryByName.get(member);
            if (!entry) throw Error(`Missing Unity bundle ${member}`);
            const targets = pendingOutputs.filter(
              (a) => a.input === input.id && a.member === member,
            );
            const payload = await entry.getData(new Uint8ArrayWriter(), {
              password:
                targets.find((o) => o.password)?.password ?? input.password,
            });
            if (targets.every((o) => o.kind === 'copy')) {
              for (const output of targets)
                await putDirect(output, payload, output.mime ?? 'audio/ogg');
              continue;
            }
            while (inFlight.size >= maxInFlight && !firstError)
              await Promise.race(inFlight);
            if (firstError) break;
            const promise = runBundle(payload, targets)
              .catch((error) => {
                firstError ??= error;
              })
              .finally(() => inFlight.delete(promise));
            inFlight.add(promise);
          }
        } finally {
          await zip.close();
        }
      }
      if (inFlight.size) await Promise.all(inFlight);
      if (firstError) throw firstError;
    } else {
      for (const input of bundleInputs) {
        const rawArchive = await loadOriginal(input.id);
        if (!rawArchive) {
          if (tolerant) {
            diagnostics.push({
              code: 'missing-bundle-archive',
              detail: `Missing bundle archive ${input.filename}`,
            });
            continue;
          }
          throw Error(`Missing original input ${input.id}`);
        }
        const zip = openBundle(input, rawArchive);
        try {
          const entries = await zip.getEntries();
          const entryByName = new Map(entries.map((e) => [e.filename, e]));
          const members = [
            ...new Set(
              pendingOutputs
                .filter((a) => a.input === input.id && a.member)
                .map((a) => a.member),
            ),
          ];
          for (const member of members) {
            const entry = entryByName.get(member);
            if (!entry) {
              if (tolerant) {
                diagnostics.push({
                  code: 'missing-bundle-member',
                  detail: `Missing Unity bundle ${member}`,
                });
                continue;
              }
              throw Error(`Missing Unity bundle ${member}`);
            }
            const targets = pendingOutputs.filter(
              (a) => a.input === input.id && a.member === member,
            );
            const payload = await entry.getData(new Uint8ArrayWriter(), {
              password:
                targets.find((o) => o.password)?.password ?? input.password,
            });
            const res = await processBundle({
              payload,
              targets,
              tolerant,
              encodeTexture: encodeTextureViaPool,
              onWritten: trackWritten,
              onOutputDone: () =>
                report(
                  'Importing story media',
                  produced.length + 1,
                  recipe.outputs.length,
                ),
            });
            for (const item of res.audio) audio.push(item);
            for (const file of res.produced) produced.push(file);
            for (const diag of res.diagnostics ?? []) diagnostics.push(diag);
            report(
              'Importing story media',
              produced.length,
              recipe.outputs.length,
            );
          }
        } finally {
          await zip.close();
        }
      }
    }

    if (!tolerant || recipe.requireComplete) {
      const written = new Set(produced.map((file) => file.url));
      const missing = recipe.outputs.find((output) => !written.has(output.url));
      if (missing) throw Error('Incomplete chapter: ' + missing.url);
    }

    const { source, names } = recipe.inlineSource
      ? recipe.inlineSource
      : recipe.source
        ? await exportDatabaseChapter(
            cachedSource ? null : await loadOriginal(recipe.source.input),
            recipe.source,
            recipe.group,
            (done, total) =>
              report('Decoding original story database', done, total),
          )
        : {
            source: JSON.parse(
              utf8Decoder.decode(await loadOriginal(recipe.story)),
            ),
            names: JSON.parse(
              utf8Decoder.decode(await loadOriginal(recipe.characters)),
            ),
          };
    const chapter = compileStory(source, names, { tolerant });
    // The pinned compiler defaults to JP. A live Global import must retain
    // its regional identity in both chapter and program.
    if (recipe.inlineSource) {
      if (
        source.GroupId !== recipe.group ||
        ![`ba-jp-${recipe.group}`, `ba-gl-${recipe.group}`].includes(
          recipe.episode.id,
        )
      )
        throw Error('The BA source does not match the selected chapter.');
      chapter.id = recipe.episode.id;
    }
    const assets = structuredClone(recipe.assets);
    if (musicGaps.length) {
      for (const gap of musicGaps) delete assets.music[gap.value];
      (assets.sourceGaps ??= []).push(...musicGaps);
    }
    if (omitted.size) {
      for (const [name, url] of Object.entries(assets.effects))
        if (omitted.has(url)) delete assets.effects[name];
    }
    if (recipe.inlineSource && tolerant && !recipe.requireComplete) {
      const available = new Set(produced.map((file) => file.url));
      for (const collection of [assets.emotions, assets.effects, assets.popups])
        for (const [name, url] of Object.entries(collection ?? {}))
          if (!available.has(url)) delete collection[name];
      for (const [id, background] of Object.entries(assets.backgrounds)) {
        if (background.renderer !== 'spine' && !available.has(background.url))
          delete assets.backgrounds[id];
      }
    }
    for (const [index, plan] of models.entries()) {
      report(
        'Extracting Blue Archive characters',
        liveTotal - models.length + index,
        liveTotal,
      );
      const actors = plan.actors.map((name) => assets.characters[name]);
      const backgrounds = (plan.backgrounds ?? []).map(
        (id) => assets.backgrounds[id],
      );
      const base = actors[0] ?? backgrounds[0];
      let model;
      try {
        model = await extractLiveSpine(plan, originalBytes, ensureTextureInit);
        for (const bg of backgrounds)
          bg.animation = backgroundAnimation(
            bg.name,
            bg.animation,
            model.expressionNames,
          );
      } catch (error) {
        if (!tolerant || recipe.requireComplete) throw error;
        diagnostics.push({
          code: backgrounds.length
            ? 'missing-background'
            : 'missing-character-model',
          detail: plan.model + ': ' + error.message,
        });
        for (const id of plan.backgrounds ?? []) delete assets.backgrounds[id];
        for (const actor of actors) {
          actor.invisible = true;
          actor.skeleton = actor.atlas = '';
        }
        continue;
      }
      // Only commit a complete, decodable model. Keep storage failures fatal
      // so the normal worker rollback removes partially written files.
      const directory = base.atlas.slice(0, base.atlas.lastIndexOf('/') + 1);
      const pages = model.pages.map((page) => directory + page.name);
      const write = async (url, bytes, mime) => {
        produced.push(
          await writeVerifiedOutput(media, { url }, bytes, mime, trackWritten),
        );
      };
      await write(base.atlas, model.atlasBytes, 'text/plain');
      await write(
        base.skeleton,
        model.skeletonBytes,
        'application/octet-stream',
      );
      for (const [i, page] of model.pages.entries())
        await write(pages[i], page.bytes, 'image/png');
      for (const bg of backgrounds) bg.pages = pages;
      for (const actor of actors) {
        actor.pages = pages;
        actor.expressionNames = model.expressionNames;
        if (actor.skin && !model.skins.includes(actor.skin)) {
          diagnostics.push({
            code: 'missing-character-skin',
            detail: plan.model + ': ' + actor.skin,
          });
          delete actor.skin;
        }
      }
    }
    if (models.length) report('Compiling story', liveTotal, liveTotal);
    if (recipe.localization) {
      const english =
        cachedEnglish ??
        (await exportDatabaseChapter(
          await loadOriginal(recipe.localization.input),
          recipe.localization,
          recipe.group,
          (done, total) =>
            report('Decoding original English story database', done, total),
        ));
      localizeBaChapter(chapter, source, english.source, english.names);
    } else if (
      recipe.inlineSource &&
      recipe.episode.textLocales?.includes('en')
    ) {
      const english = chapter.id.startsWith('ba-gl-')
        ? { source, names }
        : recipe.inlineSource.english;
      if (english)
        localizeBaChapter(chapter, source, english.source, english.names);
    }
    if (
      recipe.inlineSource &&
      chapter.id.startsWith('ba-jp-') &&
      recipe.episode.textLocales?.includes('zh-CN') &&
      source.chinese
    ) {
      localizeBaChinese(chapter, source, source.chinese);
      addChineseCaptions(assets, source.chinese.captions);
    }
    assets.files = produced;
    if (recipe.inlineSource && tolerant && !recipe.requireComplete)
      reconcileLiveAudio(assets);
    assertBaAssets(assets);
    const program = compileBaScenes(source, chapter, assets, {
      tolerant,
      missingReferenceArt: omitted.size > 0,
    });
    if (omitted.size) program.omittedReferenceArt = [...omitted];
    const allDiagnostics = [
      ...diagnostics,
      ...(chapter.diagnostics ?? []),
      ...(program.diagnostics ?? []),
    ];
    // Match the maintainer importer's shared-reader annotations.
    for (const node of chapter.nodes) {
      const row = source.content[node.source?.row];
      if (row?.VoiceJp) node.voice = assets.voices?.[row.VoiceJp];
      if (node.kind === 'video') {
        const video = /(?:^|\n)#(?:video|videons2);([^\n;]+)/.exec(
          canonicalBaScript(row?.ScriptKr ?? ''),
        )?.[1];
        node.video = assets.videos?.[video];
        if (!node.video) {
          if (tolerant) {
            allDiagnostics.push({
              code: 'missing-video',
              row: node.source?.row,
              detail: `Missing movie for ${node.id}: ${video}`,
            });
            node.kind = 'text';
          } else {
            throw Error(`Missing movie for ${node.id}: ${video}`);
          }
        }
      }
      if (
        row &&
        /#(?:st[mr]?|place|title|continued|Ending|nextepisode)(?:;|$)/.test(
          canonicalBaScript(row.ScriptKr),
        )
      )
        node.scene.window = 'system';
      const font = row && /#fontsize;(\d+)/.exec(row.ScriptKr);
      if (font) node.scene.fontScale = Number(font[1]) / 80;
    }
    if (allDiagnostics.length) program.diagnostics = allDiagnostics;
    if (recipe.inlineSource) program.localImport = !recipe.requireComplete;

    // Commit chapter metadata directly to onlystory.media.v1 only after all
    // pinned inputs and derived outputs have succeeded.
    const prefix = recipe.inlineSource
      ? recipe.episode.content.url.slice(
          0,
          recipe.episode.content.url.lastIndexOf('/'),
        )
      : `/private/ba-jp/${recipe.group}`;
    const metadata = [
      [recipe.episode.content.url, chapter],
      [recipe.episode.content.sceneUrl, program],
      [prefix + '/assets.json', assets],
      [prefix + '/source.json', source],
      [prefix + '/characters.json', names],
      [
        prefix + '/provenance.json',
        {
          importer: `ba-originals-v${recipe.version}`,
          inputs: recipe.inputs,
          importedAt: new Date().toISOString(),
        },
      ],
    ];
    await Promise.all(
      metadata.map(async ([url, value]) => {
        const bytes = utf8(JSON.stringify(value));
        trackWritten(url);
        await media.put(
          url,
          new Response(bytes, {
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': String(bytes.byteLength),
            },
          }),
        );
      }),
    );

    if (pendingOutputs.length) {
      const receipts = await caches.open('onlystory.ba-output.v1');
      const byUrl = new Map(produced.map((file) => [file.url, file]));
      await mapBounded(pendingOutputs, 16, async (output) => {
        const file = byUrl.get(output.url);
        if (file) await recordOutput(recipe, output, file, receipts);
      });
    }

    const normalizePath = (url) => {
      const parsed = new URL(url, 'http://localhost');
      return parsed.pathname + parsed.search;
    };
    const installationFiles = [
      ...new Set([
        ...produced.map((file) => normalizePath(file.url)),
        ...metadata.map(([url]) => normalizePath(url)),
      ]),
    ];

    return {
      elapsedMs: performance.now() - started,
      inputs: originals.size,
      outputs: produced.length,
      sourceRows: source.content.length,
      chapterNodes: chapter.nodes.length,
      choices: chapter.coverage.choices,
      steps: program.steps.length,
      models: Object.keys(assets.characters).length,
      audio,
      files: produced,
      installationFiles,
      coverage: chapter.coverage,
      warnings: program.warnings,
      ...(allDiagnostics.length ? { diagnostics: allDiagnostics } : {}),
    };
  } catch (error) {
    if (writtenKeys.length) {
      await Promise.allSettled(writtenKeys.map((url) => media.delete(url)));
    }
    throw error;
  }
}

if (typeof self !== 'undefined') {
  self.onmessage = async ({ data }) => {
    if (data.type === 'converted') {
      const pending = conversions.get(data.id);
      if (pending) {
        conversions.delete(data.id);
        if (data.error) pending.reject(Error(data.error));
        else pending.resolve(data.bytes);
      }
      return;
    }
    if (data.type === 'pool-result') {
      const pending = poolTasks.get(data.taskId);
      if (pending) {
        poolTasks.delete(data.taskId);
        if (data.error) pending.reject(Error(data.error));
        else pending.resolve(data.result);
      }
      return;
    }
    if (data.type === 'encode-texture' || data.type === 'decode-texture') {
      try {
        let { rgba, width, height } = data;
        if (data.type === 'decode-texture') {
          await ensureTextureInit();
          ({ data: rgba, width, height } = await decodeTexture2D(data.texture));
        }
        const png = await encodePng(rgba, width, height);
        const hash = await sha(png);
        emit(
          {
            type: 'task-complete',
            jobId: data.jobId,
            result: { png, sha256: hash },
          },
          [png.buffer],
        );
      } catch (error) {
        emit({
          type: 'task-error',
          jobId: data.jobId,
          message: error.message || String(error),
        });
      }
      return;
    }
    if (data.type === 'process-bundle') {
      try {
        const result = await processBundle({
          payload: data.payload,
          targets: data.targets,
          tolerant: data.tolerant === true,
          onWritten: (url) => emit({ type: 'written', jobId: data.jobId, url }),
        });
        emit({ type: 'task-complete', jobId: data.jobId, result });
      } catch (error) {
        emit({
          type: 'task-error',
          jobId: data.jobId,
          message: error.message || String(error),
        });
      }
      return;
    }
    try {
      emit({
        type: 'complete',
        jobId: data.jobId,
        result: await run(data),
      });
    } catch (error) {
      emit({
        type: 'error',
        jobId: data.jobId,
        message: error.message || String(error),
      });
    }
  };
}
