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

type CatalogRequest<T> = {
  key: string;
  transport: typeof fetch | DynamicBaImportOptions['desktopFetch'];
  controller: AbortController;
  result: Promise<T>;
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
  // Keep at most the last request per catalog, even for mixed revisions.
  private media: { current?: CatalogRequest<BaCatalogEntry[]> } = {};
  private bundle: { current?: CatalogRequest<BaCatalogEntry[]> } = {};
  private global: {
    current?: CatalogRequest<[BaCatalogEntry[], BaCatalogEntry[]]>;
  } = {};

  read(
    kind: 'media' | 'bundle',
    url: string,
    recipe: BaLiveRecipe,
    options: DynamicBaImportOptions,
    signal: AbortSignal,
    load: (signal: AbortSignal) => Promise<BaCatalogEntry[]>,
  ) {
    return this.subscribe(
      this[kind],
      url,
      recipe,
      options,
      signal,
      load,
      (entries) => {
        if (!entries.length) return false;
        sharedCatalogs.add(entries);
        return true;
      },
    );
  }

  readGlobal(
    url: string,
    recipe: BaLiveRecipe,
    options: DynamicBaImportOptions,
    signal: AbortSignal,
    load: (
      signal: AbortSignal,
    ) => Promise<[BaCatalogEntry[], BaCatalogEntry[]]>,
  ) {
    return this.subscribe(
      this.global,
      url,
      recipe,
      options,
      signal,
      load,
      (entries) => {
        for (const catalog of entries) sharedCatalogs.add(catalog);
        return true;
      },
    );
  }

  private async subscribe<T>(
    slot: { current?: CatalogRequest<T> },
    url: string,
    recipe: BaLiveRecipe,
    options: DynamicBaImportOptions,
    signal: AbortSignal,
    load: (signal: AbortSignal) => Promise<T>,
    cache: (entries: T) => boolean,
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

    let request = slot.current;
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
      slot.current = request;
    }
    const active = request;
    active.readers++;
    let abort!: () => void;
    try {
      const entries = await new Promise<T>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        active.result.then(resolve, reject);
        if (signal.aborted) abort();
      });
      signal.throwIfAborted();
      active.ready = cache(entries);
      return entries;
    } finally {
      if (openBatch === this) openBatch = undefined;
      signal.removeEventListener('abort', abort);
      if (--active.readers === 0 && !active.ready) {
        if (slot.current === active) slot.current = undefined;
        // Desktop IPC cannot abort one request. Discard its late response
        // without canceling unrelated downloads.
        active.controller.abort();
      }
    }
  }
}
