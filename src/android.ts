import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  DesktopCatalogAssetSpec,
  DesktopPreparedOriginal,
} from './downloads/providers';

type Prepared = Extract<DesktopPreparedOriginal, { kind: 'url' }>;
interface AndroidPlugin {
  prepareOriginal(options: { id: number }): Promise<Prepared>;
  prepareCatalogAsset(spec: DesktopCatalogAssetSpec): Promise<Prepared>;
  fetchAllowlisted(options: { url: string; maxBytes?: number }): Promise<{
    token: string;
    url: string;
    status: number;
    contentType: string;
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
    async fetchAllowlisted(url, options) {
      const result = await plugin.fetchAllowlisted({ url, ...options });
      try {
        return {
          bytes: await readLocal(result.url),
          status: result.status,
          contentType: result.contentType,
        };
      } finally {
        await plugin.release({ token: result.token });
      }
    },
    cancelDownloads: () => plugin.cancelDownloads(),
  };
}

// Project SEKAI uses the Fetch API even on desktop. Only route the app's
// explicit source GETs through native HTTP. All other requests stay in WebView.
export async function fetchPjsk(
  input: RequestInfo | URL,
  init?: RequestInit,
  maxBytes = 128 * 1024 * 1024,
): Promise<Response> {
  if (!android) return fetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  init?.signal?.throwIfAborted();
  const result = await android.fetchAllowlisted({ url, maxBytes });
  try {
    init?.signal?.throwIfAborted();
    const bytes = await readLocal(result.url, init?.signal);
    return new Response(result.status === 204 ? null : bytes, {
      status: result.status,
      headers: {
        'Content-Type': result.contentType,
        'Content-Length': String(bytes.length),
      },
    });
  } finally {
    await android.release({ token: result.token });
  }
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
