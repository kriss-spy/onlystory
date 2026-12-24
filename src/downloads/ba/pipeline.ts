export const BA_PIPELINE_CHAPTERS = 2;

export class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get busy() {
    return this.active >= this.limit;
  }
  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
    } else {
      await new Promise<void>((resolve, reject) => {
        const next = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          const index = this.waiting.indexOf(next);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(
            signal.reason ?? new DOMException('Import canceled', 'AbortError'),
          );
        };
        this.waiting.push(next);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    };
  }
}

export const pipelineGate = new Semaphore(BA_PIPELINE_CHAPTERS);

export async function withBaPipelineSlot<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
) {
  const release = await pipelineGate.acquire(signal);
  try {
    signal.throwIfAborted();
    return await run();
  } finally {
    release();
  }
}
