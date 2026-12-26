import type { BaCatalogEntry, DynamicBaImportOptions } from '../ba-live';
import type { BaLiveRecipe } from '../user-catalog';

// Only the importer's private online results are stable. Local files and
// callers of the public planner can supply new or mutated entries each time.
const sharedCatalogs = new WeakSet<BaCatalogEntry[]>();

export function catalogIndex<T>(build: (entries: BaCatalogEntry[]) => T) {
  const indexes = new WeakMap<BaCatalogEntry[], T>();
  return (entries: BaCatalogEntry[]) => {
    if (!sharedCatalogs.has(entries)) return build(entries);
    let index = indexes.get(entries);
    if (!index) {
      index = build(entries);
      indexes.set(entries, index);
    }
    return index;
  };
}

type CatalogRequest = {
  key: string;
  transport: typeof fetch | DynamicBaImportOptions['desktopFetch'];
  controller: AbortController;
  result: Promise<BaCatalogEntry[]>;
  readers: number;
  ready: boolean;
};

// Join before waiting for a pipeline slot. Once a read settles only callers
// already in the queue retain this batch, even if installation takes hours.
let openBatch: BaCatalogBatch | undefined;

export function joinBaCatalogBatch() {
  return (openBatch ??= new BaCatalogBatch());
}

export class BaCatalogBatch {
  // Keep at most the last media and bundle request, even for mixed revisions.
  private requests = new Map<'media' | 'bundle', CatalogRequest>();

  async read(
    kind: 'media' | 'bundle',
    url: string,
    recipe: BaLiveRecipe,
    options: DynamicBaImportOptions,
    signal: AbortSignal,
    load: (signal: AbortSignal) => Promise<BaCatalogEntry[]>,
  ) {
    signal.throwIfAborted();
    if (recipe.kind !== 'ba-live' || !recipe.gameVersion) return load(signal);

    const transport =
      options.fetchImpl ?? options.desktopFetch ?? globalThis.fetch;
    const key = JSON.stringify([
      url,
      recipe.region,
      recipe.gameVersion,
      recipe.schemaVersion,
      recipe.resourceBaseUrl,
      recipe.mediaCatalogUrl,
      recipe.bundleCatalogUrl,
      recipe.excelDbUrl,
      recipe.excelDbBytes,
      recipe.excelDbCrc,
      options.fetchImpl || !options.desktopFetch ? 'fetch' : 'desktop',
    ]);
    let request = this.requests.get(kind);
    if (!request || request.key !== key || request.transport !== transport) {
      const controller = new AbortController();
      request = {
        key,
        transport,
        controller,
        result: load(controller.signal),
        readers: 0,
        ready: false,
      };
      this.requests.set(kind, request);
    }
    const active = request;
    active.readers++;
    let abort!: () => void;
    try {
      const entries = await new Promise<BaCatalogEntry[]>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        active.result.then(resolve, reject);
        if (signal.aborted) abort();
      });
      signal.throwIfAborted();
      if (entries.length) {
        active.ready = true;
        sharedCatalogs.add(entries);
      }
      return entries;
    } finally {
      if (openBatch === this) openBatch = undefined;
      signal.removeEventListener('abort', abort);
      if (--active.readers === 0 && !active.ready) {
        if (this.requests.get(kind) === active) this.requests.delete(kind);
        // Desktop IPC cannot abort one request. Discard its late response
        // without canceling unrelated downloads.
        active.controller.abort();
      }
    }
  }
}
