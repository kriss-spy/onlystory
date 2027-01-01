import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  DesktopCatalogAssetSpec,
  DesktopPreparedOriginal,
  SourceFetchOptions,
} from './downloads/providers';

type Prepared = Extract<DesktopPreparedOriginal, { kind: 'url' }>;
interface AndroidPlugin {
  prepareOriginal(options: { id: number }): Promise<Prepared>;
  prepareCatalogAsset(spec: DesktopCatalogAssetSpec): Promise<Prepared>;
  fetchAllowlisted(options: {
    url: string;
    maxBytes?: number;
    mirror?: boolean;
  }): Promise<{
    token: string;
    url: string;
    status: number;
    contentType: string;
    pinnedVersion?: string;
  }>;
  release(options: { token: string }): Promise<void>;
  cancelDownloads(): Promise<void>;
  getMedia(options: {
    key: string;
  }): Promise<{ url?: string; bytes: number; contentType: string }>;
  putMedia(options: {
    key: string;
    base64: string;
    append: boolean;
    complete: boolean;
    contentType: string;
  }): Promise<void>;
  listMedia(): Promise<{ keys: string[]; sizes: Record<string, number> }>;
  removeMedia(options: { key: string }): Promise<void>;
  storage(): Promise<{ bytes: number }>;
  clearOriginals(): Promise<void>;
}
export const android =
  Capacitor.getPlatform() === 'android'
    ? registerPlugin<AndroidPlugin>('Onlystory')
    : undefined;

async function readLocal(url: string, signal?: AbortSignal | null) {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok)
    throw Error('Cannot read downloaded file (' + response.status + ').');
  return new Uint8Array(await response.arrayBuffer());
}

function waitForRetry(ms: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function fetchAndroidSource(
  plugin: Pick<AndroidPlugin, 'fetchAllowlisted' | 'release'>,
  url: string,
  { maxBytes, signal, validate }: SourceFetchOptions = {},
) {
  async function transfer(mirror: boolean) {
    // A single chapter can need hundreds of SEKAI requests. Retry only a
    // native transport interruption, before publishing any bytes to the reader.
    const delays = [500, 1500];
    for (let i = 0; ; i++) {
      signal?.throwIfAborted();
      try {
        return await plugin.fetchAllowlisted({ url, maxBytes, mirror });
      } catch (error) {
        signal?.throwIfAborted();
        if (
          i >= delays.length ||
          !url.startsWith('https://storage.sekai.best/') ||
          (error as { code?: string })?.code !== 'TRANSIENT_NETWORK'
        )
          throw error;
        await waitForRetry(delays[i], signal);
      }
    }
  }
  async function attempt(mirror: boolean) {
    const result = await transfer(mirror);
    try {
      signal?.throwIfAborted();
      const bytes = await readLocal(result.url, signal);
      if (
        result.status !== 200 ||
        !bytes.length ||
        (maxBytes && bytes.length > maxBytes)
      )
        throw Error(
          `Invalid response from ${new URL(url).hostname} (HTTP ${result.status}).`,
        );
      await validate?.(bytes, mirror, result.pinnedVersion);
      signal?.throwIfAborted();
      return { bytes, status: result.status, contentType: result.contentType };
    } finally {
      await plugin.release({ token: result.token });
    }
  }
  try {
    return await attempt(false);
  } catch (error) {
    signal?.throwIfAborted();
    // Only reviewed game importers provide validators. The native plugin
    // resolves the exact URL against the APK's pins and verifies the bytes.
    if (
      !validate ||
      !url.startsWith('https://raw.githubusercontent.com/') ||
      (error as { code?: string })?.code === 'ABORTED'
    )
      throw error;
    try {
      return await attempt(true);
    } catch (fallback) {
      signal?.throwIfAborted();
      if ((fallback as { code?: string })?.code === 'ABORTED') throw fallback;
      const reason = (cause: unknown) =>
        cause instanceof Error ? cause.message : String(cause);
      throw Error(
        `raw.githubusercontent.com — ${reason(error)} ${reason(fallback)}`,
        { cause: fallback },
      );
    }
  }
}

export function installAndroidBridge() {
  const plugin = android;
  if (!plugin) return;
  window.onlystoryDesktop = {
    platform: 'android',
    mediaCache: createAndroidCache(plugin),
    prepareOriginal: (id) => plugin.prepareOriginal({ id }),
    readOriginal: async (id) =>
      readLocal((await plugin.prepareOriginal({ id })).url),
    prepareCatalogAsset: (spec) => plugin.prepareCatalogAsset(spec),
    readCatalogAsset: async (spec) =>
      readLocal((await plugin.prepareCatalogAsset(spec)).url),
    fetchAllowlisted: (url, options) =>
      fetchAndroidSource(plugin, url, options),
    cancelDownloads: () => plugin.cancelDownloads(),
  };
}

// Project SEKAI uses the Fetch API even on desktop. Only route the app's
// explicit source GETs through native HTTP. All other requests stay in WebView.
export async function fetchPjsk(
  input: RequestInfo | URL,
  init?: RequestInit,
  maxBytes = 128 * 1024 * 1024,
  validate?: SourceFetchOptions['validate'],
): Promise<Response> {
  if (!android) return fetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  const { bytes, status, contentType } = await fetchAndroidSource(
    android,
    url,
    { maxBytes, signal: init?.signal, validate },
  );
  return new Response(bytes, {
    status,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
    },
  });
}

type MediaPlugin = Pick<
  AndroidPlugin,
  'getMedia' | 'putMedia' | 'removeMedia' | 'listMedia'
>;

function mediaKey(input: RequestInfo | URL) {
  const url = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );
  url.hash = '';
  return url.href;
}

function encodeChunk(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function createAndroidCache(plugin: MediaPlugin): Cache {
  const writes = new Map<string, Promise<void>>();
  async function write(key: string, response: Response) {
    const contentType =
      response.headers.get('content-type') || 'application/octet-stream';
    // Use bounded binary chunks even when the browser returns an entire
    // Response as a single buffer. A final message publishes atomically.
    const reader = response.body?.getReader();
    let append = false;
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        const size = 192 * 1024;
        for (let i = 0; i < value.length; i += size) {
          await plugin.putMedia({
            key,
            contentType,
            append,
            complete: false,
            base64: encodeChunk(value.subarray(i, i + size)),
          });
          append = true;
        }
      }
      await plugin.putMedia({
        key,
        contentType,
        append,
        complete: true,
        base64: '',
      });
    } finally {
      reader?.releaseLock();
    }
  }
  const cache: Pick<Cache, 'put' | 'match' | 'keys' | 'delete'> = {
    async put(input, response) {
      const key = mediaKey(input);
      const current = (writes.get(key) ?? Promise.resolve())
        .catch(() => {})
        .then(() => write(key, response));
      writes.set(key, current);
      try {
        await current;
      } finally {
        if (writes.get(key) === current) writes.delete(key);
      }
    },
    async match(input) {
      const entry = await plugin.getMedia({ key: mediaKey(input) });
      if (!entry.url) return;
      const response = await fetch(entry.url, { cache: 'no-store' });
      if (!response.ok) throw Error('Cannot read installed media.');
      return new Response(response.body, {
        headers: {
          'Content-Type': entry.contentType,
          'Content-Length': String(entry.bytes),
        },
      });
    },
    async keys(input) {
      const { keys } = await plugin.listMedia();
      return keys
        .filter((key) => !input || key === mediaKey(input))
        .map((key) => new Request(key));
    },
    async delete(input) {
      const key = mediaKey(input);
      await writes.get(key)?.catch(() => {});
      if (!(await plugin.getMedia({ key })).url) return false;
      await plugin.removeMedia({ key });
      return true;
    },
  };
  return cache as Cache;
}
