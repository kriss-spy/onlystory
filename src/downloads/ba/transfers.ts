import { referenceInput } from './reference-art';
import type { ImportProgress } from '../ba';
import type { BaOriginal } from '../ba-catalog';
import type { BaAssetPlanInput, DynamicBaImportOptions } from '../ba-live';
import type { DesktopPreparedOriginal } from '../providers';
import { Semaphore } from './pipeline';

export const BA_DOWNLOAD_CONCURRENCY = 8;
const gate = new Semaphore(BA_DOWNLOAD_CONCURRENCY);

export type BaInput = BaOriginal | BaAssetPlanInput;
export type CatalogTransfer = DynamicBaImportOptions['prepareCatalogAsset'];

type Payload =
  | DesktopPreparedOriginal
  | {
      kind: 'bytes';
      bytes: Uint8Array<ArrayBuffer>;
      verified: false;
      sha256?: undefined;
    };
type Job = {
  promise: Promise<Payload>;
  controller: AbortController;
  subscribers: number;
  shared: boolean;
};
const pending = new Map<string, Job>();

async function retrieve(
  input: BaInput,
  prepare: CatalogTransfer,
  signal: AbortSignal,
): Promise<Payload> {
  const release = await gate.acquire(signal);
  try {
    signal.throwIfAborted();
    const desktop =
      typeof window !== 'undefined' ? window.onlystoryDesktop : undefined;
    const pinnedId = 'role' in input ? input.pinnedId : input.id;
    if (pinnedId !== undefined && desktop?.prepareOriginal)
      return await desktop.prepareOriginal(pinnedId);
    if ('role' in input && prepare)
      return await prepare({
        url: input.url,
        bytes: input.bytes,
        ...(input.md5 ? { md5: input.md5 } : { crc: input.crc }),
        filename: input.filename,
      });
    if (pinnedId !== undefined && desktop?.readOriginal && !('role' in input))
      return {
        kind: 'bytes',
        bytes: await desktop.readOriginal(pinnedId),
        verified: false,
      };
    throw Error('Choose the original files to import this story.');
  } finally {
    release();
  }
}

async function sharedTransfer(
  input: BaInput,
  prepare: CatalogTransfer,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  // Live IDs are offsets in a chapter's plan. Only share transfers with the
  // same URL and verification constraints, then bind each chapter's own ID.
  const key =
    'role' in input
      ? JSON.stringify([
          input.url,
          input.bytes,
          input.crc,
          input.md5,
          input.pinnedId,
        ])
      : JSON.stringify([input.id, input.sha256]);
  let job = pending.get(key);
  if (!job) {
    const controller = new AbortController();
    const promise = retrieve(input, prepare, controller.signal).finally(() => {
      if (pending.get(key)?.promise === promise) pending.delete(key);
    });
    job = { controller, promise, subscribers: 0, shared: false };
    pending.set(key, job);
  }
  const active = job;
  if (++active.subscribers > 1) active.shared = true;
  let abort!: () => void;
  try {
    const payload = await new Promise<Payload>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      active.promise.then(resolve, reject);
    });
    const bytes =
      payload.kind === 'url' ? payload.bytes : payload.bytes.byteLength;
    if (
      bytes !== input.bytes ||
      ('sha256' in input && payload.verified && payload.sha256 !== input.sha256)
    )
      throw Error('Original checksum mismatch: ' + input.filename);
    const common = {
      id: input.id,
      filename: input.filename,
      bytes,
      sha256: payload.sha256,
      verified: payload.verified,
    };
    if (payload.kind === 'url') return { ...common, url: payload.url };
    const raw =
      payload.bytes instanceof Uint8Array
        ? payload.bytes
        : new Uint8Array(payload.bytes);
    return { ...common, buffer: active.shared ? raw.slice() : raw };
  } finally {
    signal.removeEventListener('abort', abort);
    // Desktop cancellation is global. Stop only this job's queued work.
    if (--active.subscribers === 0 && pending.get(key) === active) {
      pending.delete(key);
      active.controller.abort();
    }
  }
}

export async function downloadBaInputs(
  inputs: BaInput[],
  prepare: CatalogTransfer,
  signal: AbortSignal,
  report: (value: ImportProgress) => void,
  supplements?: ReadonlyMap<number, File>,
) {
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, stop.signal]);
  const total = inputs.reduce((n, a) => n + a.bytes, 0);
  let next = 0,
    bytes = 0;
  const unavailableInputs = new Set<number>();
  const files: unknown[] = [];
  const transfer: Transferable[] = [];
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(BA_DOWNLOAD_CONCURRENCY, inputs.length) },
        async () => {
          while (next < inputs.length) {
            combined.throwIfAborted();
            const input = inputs[next++];
            const item =
              supplements?.get(input.id) ??
              (await sharedTransfer(input, prepare, combined).catch((error) => {
                combined.throwIfAborted();
                // Only a missing segmented track can use its planned silence.
                // Keep cancellation, corrupt transfers and disk errors fatal.
                const missingSegment =
                  'role' in input &&
                  input.role === 'bgm' &&
                  input.musicFallback?.length &&
                  error?.name !== 'AbortError' &&
                  /HTTP (?:403|404|410)\b|No local media match for /.test(
                    error?.message,
                  );
                if (!missingSegment && !referenceInput(input.url)) throw error;
                unavailableInputs.add(input.id);
                return null;
              }));
            combined.throwIfAborted();
            if (item) {
              files.push(item);
              if ('buffer' in item) transfer.push(item.buffer.buffer);
            }
            bytes += input.bytes;
            report({
              bytes,
              total,
              fraction: (0.6 * bytes) / Math.max(1, total),
              filesDone: files.length + unavailableInputs.size,
              filesTotal: inputs.length,
              message: 'Downloading original files',
            });
          }
        },
      ),
    );
    return { files, transfer, unavailableInputs };
  } catch (error) {
    stop.abort();
    throw error;
  }
}
