import { android, fetchPjsk } from '../android';
import { md5 } from '@noble/hashes/legacy.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { parseVoiceListing } from '../../scripts/pjsk-voice-listing.mjs';
import {
  PjskNetworkError,
  pjskNetworkFailure,
  PjskSourceChangedError,
  type PjskFile,
} from './pjsk-recipe';

// Only replace passive media from the same reviewed URL. No scripts, model
// settings, motions, binaries or arbitrary hosts can use this path.
function mediaSource(file: PjskFile) {
  if (!file.sourceUrl) return;
  const source = new URL(file.sourceUrl);
  if (
    source.origin !== 'https://storage.sekai.best' ||
    source.search ||
    source.hash
  )
    return;
  const [, bucket, ...parts] = source.pathname.split('/');
  const key = decodeURIComponent(parts.join('/'));
  const ext = key.split('.').at(-1)!;
  if (!file.url.endsWith('.' + ext)) return;
  if (
    (bucket === 'sekai-jp-assets' && /\.(mp3|webp|mp4)$/.test(key)) ||
    (bucket === 'sekai-live2d-assets' && key.endsWith('.png'))
  )
    return { bucket, key, ext };
}

export function mediaLimit(file: PjskFile) {
  // Keep a hard bound even when an upstream server sends no Content-Length.
  return mediaSource(file)
    ? Math.max(file.bytes, Math.min(128 * 1024 * 1024, file.bytes * 3 + 65536))
    : file.bytes;
}

function matchesFormat(bytes: Uint8Array, ext: string) {
  const magic = (at: number, text: string) =>
    [...text].every((ch, i) => bytes[at + i] === ch.charCodeAt(0));
  switch (ext) {
    case 'mp3':
      return (
        magic(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
      );
    case 'webp':
      return magic(0, 'RIFF') && magic(8, 'WEBP');
    case 'png':
      return magic(0, '\x89PNG\r\n\x1a\n');
    case 'mp4':
      return magic(4, 'ftyp');
    default:
      return false;
  }
}

type Listing = Map<string, { bytes: number; md5: string }>;

async function listMedia(bucket: string, prefix: string, signal: AbortSignal) {
  const entries: Listing = new Map();
  let continuation = '';
  do {
    const url = new URL(`https://storage.sekai.best/${bucket}/`);
    url.searchParams.set('list-type', '2');
    url.searchParams.set('prefix', prefix);
    if (continuation) url.searchParams.set('continuation-token', continuation);
    const networkFailure = pjskNetworkFailure(url.href);
    const response = await fetchPjsk(url.href, {
      credentials: 'omit',
      signal,
      cache: 'no-cache',
      redirect: 'error',
    }).catch(networkFailure);
    if (response.status !== 200)
      throw new PjskNetworkError(url.href, `HTTP ${response.status}`);
    const xml = await response.text().catch(networkFailure);
    let page;
    try {
      page = parseVoiceListing(xml);
    } catch {
      return;
    }
    for (const item of page.entries) {
      if (
        !item.key.startsWith(prefix) ||
        entries.has(item.key) ||
        entries.size >= 5000
      )
        return;
      entries.set(item.key, item);
    }
    if (
      page.continuation &&
      (!page.entries.length || page.continuation === continuation)
    )
      return;
    continuation = page.continuation;
  } while (continuation);
  return entries;
}

function startListing(bucket: string, prefix: string) {
  const controller = new AbortController();
  // Android applies metadata limits when the native request starts. A
  // WebView timer would also count time queued behind large transfers.
  const signal = android
    ? controller.signal
    : AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
  return {
    request: listMedia(bucket, prefix, signal),
    controller,
    waiting: new Set<AbortSignal>(),
  };
}

// Voice clips share a directory per chapter. Share the listing across workers
// without coupling the cancellation of individual file transfers.
export function createMediaRefresh() {
  const listings = new Map<string, ReturnType<typeof startListing>>();
  return async (
    file: PjskFile,
    bytes: Uint8Array<ArrayBuffer>,
    signal: AbortSignal,
  ): Promise<PjskFile> => {
    signal.throwIfAborted();
    const source = mediaSource(file);
    if (
      !source ||
      bytes.length > mediaLimit(file) ||
      !matchesFormat(bytes, source.ext)
    )
      throw new PjskSourceChangedError(file);
    const { bucket, key, ext } = source;
    const prefix = key.startsWith('sound/scenario/voice/')
      ? key.slice(0, key.lastIndexOf('/') + 1)
      : key;
    const name = bucket + '/' + prefix;
    const shared = listings.get(name) ?? startListing(bucket, prefix);
    listings.set(name, shared);
    shared.waiting.add(signal);
    const abort = () => {
      shared.waiting.delete(signal);
      if (!shared.waiting.size && listings.get(name) === shared) {
        listings.delete(name);
        shared.controller.abort();
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const listing = await shared.request.finally(() => {
      signal.removeEventListener('abort', abort);
      shared.waiting.delete(signal);
    });
    signal.throwIfAborted();
    const entry = listing?.get(key);
    if (
      !entry ||
      entry.bytes !== bytes.length ||
      !/^[a-f0-9]{32}$/.test(entry.md5) ||
      entry.md5 !== bytesToHex(md5(bytes))
    )
      throw new PjskSourceChangedError(file);
    const sha256 = bytesToHex(
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    );
    return {
      url: `/private/pjsk/assets/${sha256}.${ext}`,
      sha256,
      sourceUrl: file.sourceUrl,
      bytes: bytes.length,
    };
  };
}
