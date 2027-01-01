import type { MediaConversion } from './convert';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: any) => any) | null;
  onerror: ((event: any) => any) | null;
}

export interface BaWorkerPoolOptions {
  maxWorkers?: number;
  idleMs?: number;
  chapterInactivityMs?: number;
  createWorker?: () => WorkerLike;
}

export interface ChapterRunCallbacks {
  onProgress: (data: { message: string; done: number; total: number }) => void;
  onConvert: (
    conversion: MediaConversion & { id: string },
  ) => Promise<Uint8Array<ArrayBuffer>>;
  onWritten?: (url: string) => void;
}

interface PooledWorker {
  worker: WorkerLike;
  busy: boolean;
  terminated: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingTask {
  jobId: string;
  task: Record<string, unknown>;
  transfer: Transferable[];
  signal?: AbortSignal;
  onWritten?: (url: string) => void;
  resolve: (value: any) => void;
  reject: (reason: unknown) => void;
  onAbort?: () => void;
}

function defaultMaxWorkers() {
  if (globalThis.window?.onlystoryDesktop?.platform === 'android') return 1;
  const cores =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  return Math.max(1, Math.min(cores, 4));
}

function createDefaultWorker(): WorkerLike {
  return new Worker(new URL('./worker.mjs', import.meta.url), {
    type: 'module',
  });
}

function extractTransferables(value: unknown): Transferable[] {
  if (!value || typeof value !== 'object') return [];
  const obj = value as Record<string, unknown>;
  if (obj.png instanceof Uint8Array) return [obj.png.buffer];
  if (obj.payload instanceof Uint8Array) return [obj.payload.buffer];
  if (obj.rgba instanceof Uint8Array) return [obj.rgba.buffer];
  return [];
}

// Keep unopened Cache Storage response streams until commit. A failed repair
// must restore any previous files overwritten by a worker or a helper.
async function previousFiles(
  payload: Record<string, unknown>,
  signal: AbortSignal,
) {
  const previous = new Map<string, Response>();
  const recipe = payload.recipe as
    | {
        episode?: { content?: { url: string; sceneUrl: string } };
        outputs?: { url: string }[];
      }
    | undefined;
  const content = recipe?.episode?.content;
  if (!content?.sceneUrl || typeof caches === 'undefined') return previous;
  const media = await caches.open('onlystory.media.v1');
  const prefix = content.url.slice(0, content.url.lastIndexOf('/'));
  const reused = new Set(
    (payload.preverifiedReused as { url: string }[] | undefined)?.map(
      (file) => file.url,
    ),
  );
  const urls = new Set([
    content.url,
    content.sceneUrl,
    ...['assets', 'characters', 'source', 'provenance'].map(
      (name) => prefix + '/' + name + '.json',
    ),
  ]);
  for (const output of recipe?.outputs ?? [])
    if (!reused.has(output.url)) urls.add(output.url);
  // Model pages are named by the atlas during extraction.
  const manifest = await media.match(prefix + '/assets.json');
  if (manifest) {
    const assets = await manifest.json().catch(() => null);
    if (Array.isArray(assets?.files))
      for (const file of assets.files) {
        if (
          typeof file?.url === 'string' &&
          file.url.startsWith(prefix + '/media/characters/') &&
          !reused.has(file.url)
        )
          urls.add(file.url);
      }
  }
  await Promise.all(
    [...urls].map(async (url) => {
      signal.throwIfAborted();
      const response = await media.match(url);
      if (response) previous.set(url, response);
    }),
  );
  return previous;
}

export class BaWorkerPool {
  readonly maxWorkers: number;
  private readonly idleMs: number;
  private readonly chapterInactivityMs: number;
  private readonly createWorker: () => WorkerLike;
  private readonly workers = new Set<PooledWorker>();
  private readonly taskQueue: PendingTask[] = [];
  private readonly orchestratorWaiters: (() => void)[] = [];
  private spawnedCount = 0;

  constructor(options: BaWorkerPoolOptions = {}) {
    this.maxWorkers = Math.max(1, options.maxWorkers ?? defaultMaxWorkers());
    this.chapterInactivityMs = options.chapterInactivityMs ?? 300_000;
    this.idleMs = options.idleMs ?? 120_000;
    this.createWorker = options.createWorker ?? createDefaultWorker;
  }

  get stats() {
    let active = 0;
    let idle = 0;
    for (const slot of this.workers) {
      if (slot.busy) active++;
      else idle++;
    }
    return {
      spawned: this.spawnedCount,
      active,
      idle,
      maxWorkers: this.maxWorkers,
    };
  }

  private acquireWorker(exclude?: PooledWorker): PooledWorker | null {
    for (const slot of this.workers) {
      if (!slot.busy && !slot.terminated && slot !== exclude) {
        if (slot.idleTimer) {
          clearTimeout(slot.idleTimer);
          slot.idleTimer = null;
        }
        slot.busy = true;
        return slot;
      }
    }
    if (this.workers.size < this.maxWorkers) {
      const slot: PooledWorker = {
        worker: this.createWorker(),
        busy: true,
        terminated: false,
        idleTimer: null,
      };
      this.spawnedCount++;
      this.workers.add(slot);
      return slot;
    }
    return null;
  }

  private releaseWorker(slot: PooledWorker) {
    if (slot.terminated || !this.workers.has(slot)) return;
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.busy = false;
    this.drainQueue();
    if (!slot.busy && !slot.terminated && this.idleMs > 0) {
      slot.idleTimer = setTimeout(() => {
        if (!slot.busy) this.evictWorker(slot);
      }, this.idleMs);
      (slot.idleTimer as { unref?: () => void }).unref?.();
    }
  }

  private evictWorker(slot: PooledWorker) {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    if (!slot.terminated) {
      slot.terminated = true;
      slot.worker.onmessage = null;
      slot.worker.onerror = null;
      try {
        slot.worker.terminate();
      } catch {
        // Ignore termination errors on already-dead workers.
      }
    }
    this.workers.delete(slot);
    this.drainQueue();
  }

  private drainQueue() {
    // Waiters that find no free slot requeue themselves. Visiting a requeued
    // waiter in this pass would spin forever and prevent the next worker reply.
    for (const wake of this.orchestratorWaiters.splice(0)) wake();
    while (this.taskQueue.length > 0) {
      const slot = this.acquireWorker();
      if (!slot) return;
      const next = this.taskQueue.shift()!;
      if (next.onAbort && next.signal)
        next.signal.removeEventListener('abort', next.onAbort);
      if (next.signal?.aborted) {
        this.releaseWorker(slot);
        next.reject(
          next.signal.reason ??
            new DOMException('Import canceled', 'AbortError'),
        );
        continue;
      }
      this.executeTaskOnSlot(slot, next);
    }
  }

  private executeTaskOnSlot(slot: PooledWorker, pending: PendingTask) {
    const { jobId, task, transfer, signal, onWritten, resolve, reject } =
      pending;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () =>
      finish(() => {
        this.evictWorker(slot);
        reject(
          signal?.reason ?? new DOMException('Import canceled', 'AbortError'),
        );
      });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }

    slot.worker.onerror = (event) =>
      finish(() => {
        this.evictWorker(slot);
        reject(Error(event.message || 'The worker crashed during import.'));
      });
    slot.worker.onmessage = ({ data }) => {
      if (data.type === 'written' && data.jobId === jobId) {
        onWritten?.(data.url);
        return;
      }
      if (data.type === 'task-complete' && data.jobId === jobId) {
        finish(() => {
          this.releaseWorker(slot);
          resolve(data.result);
        });
      } else if (data.type === 'task-error' && data.jobId === jobId) {
        finish(() => {
          this.releaseWorker(slot);
          reject(Error(data.message || 'Worker task failed.'));
        });
      }
    };
    try {
      slot.worker.postMessage({ ...task, jobId }, transfer);
    } catch (error) {
      finish(() => {
        this.evictWorker(slot);
        reject(error);
      });
    }
  }

  runTask<T = any>(
    task: Record<string, unknown>,
    transfer: Transferable[] = [],
    signal?: AbortSignal,
    onWritten?: (url: string) => void,
  ): Promise<T> {
    if (signal?.aborted)
      return Promise.reject(
        signal.reason ?? new DOMException('Import canceled', 'AbortError'),
      );
    return new Promise<T>((resolve, reject) => {
      const pending: PendingTask = {
        jobId: crypto.randomUUID(),
        task,
        transfer,
        signal,
        onWritten,
        resolve,
        reject,
      };
      const slot = this.acquireWorker();
      if (slot) {
        this.executeTaskOnSlot(slot, pending);
        return;
      }
      if (signal) {
        const onAbort = () => {
          const index = this.taskQueue.indexOf(pending);
          if (index >= 0) this.taskQueue.splice(index, 1);
          reject(
            signal.reason ?? new DOMException('Import canceled', 'AbortError'),
          );
        };
        pending.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.taskQueue.push(pending);
    });
  }

  async runChapter<T = any>(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    callbacks: ChapterRunCallbacks,
    signal: AbortSignal,
  ): Promise<T> {
    signal.throwIfAborted();
    const previous = await previousFiles(payload, signal);
    signal.throwIfAborted();
    const slot = await this.waitForOrchestratorSlot(signal);
    const jobId = crypto.randomUUID();
    const helperAbort = new AbortController();
    const helperSignal = AbortSignal.any([signal, helperAbort.signal]);
    const writtenKeys = new Set<string>();
    const helperWorkers = Math.max(0, this.maxWorkers - 1);

    const rollbackWritten = async () => {
      if (!writtenKeys.size || typeof caches === 'undefined') return;
      try {
        const media = await caches.open('onlystory.media.v1');
        await Promise.allSettled(
          [...writtenKeys].map(async (url) => {
            const original = previous.get(url);
            if (original) await media.put(url, original);
            else await media.delete(url);
          }),
        );
      } catch {
        // Best-effort cleanup on abort/crash.
      }
    };

    return new Promise<T>((resolve, reject) => {
      // A silent worker can otherwise occupy the single extraction slot forever.
      // Count helper writes too, so large chapters have no total time limit.
      let timer: ReturnType<typeof setTimeout>;
      const recordWritten = (url: string) => {
        activity();
        writtenKeys.add(url);
        callbacks.onWritten?.(url);
      };

      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        fn();
      };
      const stop = (reason: Error) =>
        finish(() => {
          helperAbort.abort(reason);
          this.evictWorker(slot);
          void rollbackWritten().then(() => reject(reason));
        });
      const onAbort = () =>
        stop(new DOMException('Import canceled', 'AbortError'));
      const activity = () => {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            stop(
              Error(
                'The story importer stopped responding. Retry the download to reuse verified files.',
              ),
            ),
          this.chapterInactivityMs,
        );
      };
      activity();
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }

      slot.worker.onerror = (event) =>
        stop(Error(event.message || 'The importer could not start.'));

      slot.worker.onmessage = ({ data }) => {
        if (data.jobId && data.jobId !== jobId) return;
        activity();
        if (data.type === 'progress') {
          callbacks.onProgress(data);
        } else if (data.type === 'written') {
          recordWritten(data.url);
        } else if (data.type === 'convert') {
          void callbacks.onConvert(data).then(
            (bytes) => {
              if (!settled && !signal.aborted)
                slot.worker.postMessage(
                  { type: 'converted', id: data.id, bytes },
                  [bytes.buffer],
                );
            },
            (error) => {
              if (!settled && !signal.aborted)
                slot.worker.postMessage({
                  type: 'converted',
                  id: data.id,
                  error: error instanceof Error ? error.message : String(error),
                });
            },
          );
        } else if (data.type === 'pool-task') {
          const taskTransfer = extractTransferables(data.task);
          void this.runTask(
            data.task,
            taskTransfer,
            helperSignal,
            recordWritten,
          ).then(
            (result) => {
              if (!settled && !signal.aborted) {
                const resTransfer = extractTransferables(result);
                slot.worker.postMessage(
                  { type: 'pool-result', taskId: data.taskId, result },
                  resTransfer,
                );
              }
            },
            (error) => {
              if (!settled && !signal.aborted) {
                slot.worker.postMessage({
                  type: 'pool-result',
                  taskId: data.taskId,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            },
          );
        } else if (data.type === 'error') {
          finish(() => {
            helperAbort.abort(Error(data.message));
            this.releaseWorker(slot);
            void rollbackWritten().then(() => reject(Error(data.message)));
          });
        } else if (data.type === 'complete') {
          finish(() => {
            this.releaseWorker(slot);
            const library = globalThis.window?.onlystoryDesktop?.mediaCache;
            if (!library) resolve(data.result as T);
            else
              void publishAndroidFiles(library, writtenKeys, signal).then(
                () => resolve(data.result as T),
                reject,
              );
          });
        }
      };

      try {
        slot.worker.postMessage(
          {
            type: 'run',
            jobId,
            ...payload,
            lazyOriginals: !!globalThis.window?.onlystoryDesktop?.mediaCache,
            parallelWorkers: helperWorkers > 0 ? helperWorkers + 1 : 1,
          },
          transfer,
        );
      } catch (error) {
        finish(() => {
          helperAbort.abort(error);
          this.evictWorker(slot);
          reject(error);
        });
      }
    });
  }

  private waitForOrchestratorSlot(signal: AbortSignal): Promise<PooledWorker> {
    const immediate = this.acquireWorker();
    if (immediate) return Promise.resolve(immediate);
    return new Promise<PooledWorker>((resolve, reject) => {
      const onWake = () => {
        if (signal.aborted) {
          signal.removeEventListener('abort', onAbort);
          reject(
            signal.reason ?? new DOMException('Import canceled', 'AbortError'),
          );
          return;
        }
        const slot = this.acquireWorker();
        if (slot) {
          signal.removeEventListener('abort', onAbort);
          resolve(slot);
        } else {
          this.orchestratorWaiters.push(onWake);
        }
      };
      const onAbort = () => {
        const index = this.orchestratorWaiters.indexOf(onWake);
        if (index >= 0) this.orchestratorWaiters.splice(index, 1);
        reject(
          signal.reason ?? new DOMException('Import canceled', 'AbortError'),
        );
      };
      this.orchestratorWaiters.push(onWake);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  dispose() {
    for (const waiter of this.orchestratorWaiters.splice(0)) waiter();
    for (const pending of this.taskQueue.splice(0)) {
      if (pending.onAbort && pending.signal)
        pending.signal.removeEventListener('abort', pending.onAbort);
      pending.reject(new DOMException('Worker pool disposed', 'AbortError'));
    }
    for (const slot of [...this.workers]) this.evictWorker(slot);
  }
}

let sharedPool: BaWorkerPool | null = null;

export function getBaWorkerPool() {
  return (sharedPool ??= new BaWorkerPool());
}

export function resetBaWorkerPool() {
  sharedPool?.dispose();
  sharedPool = null;
}

// The worker cannot call Capacitor. Keep its files staged until extraction
// succeeds, then stream them one at a time into the app-private library.
async function publishAndroidFiles(
  library: Cache,
  keys: Set<string>,
  signal: AbortSignal,
) {
  const staging = await caches.open('onlystory.media.v1');
  for (const key of keys) {
    signal.throwIfAborted();
    const file = await staging.match(key);
    if (!file) throw Error('Missing prepared file: ' + key);
    await library.put(key, file);
    await staging.delete(key);
  }
}
