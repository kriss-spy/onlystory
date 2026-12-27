import type { PjskLiveRecipe } from './user-catalog';

interface Pending<T> {
  controller: AbortController;
  promise: Promise<T>;
  subscribers: number;
}

/** Share a read-only result only while it is loading. Cache writes belong to each chapter. */
export function sharePendingPjskRequest<T>(
  load: (
    url: string,
    fetchImpl: typeof fetch,
    signal: AbortSignal,
  ) => Promise<T>,
) {
  const providers = new WeakMap<typeof fetch, Map<string, Pending<T>>>();

  return async (
    recipe: Pick<PjskLiveRecipe, 'region' | 'mediaRegion'>,
    url: string,
    fetchImpl: typeof fetch,
    signal: AbortSignal,
  ): Promise<T> => {
    signal.throwIfAborted();
    let requests = providers.get(fetchImpl);
    if (!requests) {
      requests = new Map();
      providers.set(fetchImpl, requests);
    }
    const key = `${recipe.region}:${recipe.mediaRegion}:${url}`;
    let pending = requests.get(key);
    if (!pending) {
      const controller = new AbortController();
      // Register the first subscriber before even a synchronous fetch can abort it.
      const promise = Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted();
          return load(url, fetchImpl, controller.signal);
        })
        .finally(() => {
          if (requests.get(key) === pending) requests.delete(key);
        });
      pending = { controller, promise, subscribers: 0 };
      requests.set(key, pending);
    }

    pending.subscribers++;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        reject(signal.reason);
        if (--pending.subscribers === 0 && requests.get(key) === pending) {
          // A retry must never join a canceled request, even if fetch ignores abort.
          requests.delete(key);
          pending.controller.abort();
        }
      };
      signal.addEventListener('abort', abort, { once: true });
      void pending.promise.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', abort);
      });
    });
  };
}
