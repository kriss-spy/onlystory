import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearPjskVerifiedIndex,
  flushPjskVerifiedIndex,
  hydratePjskVerifiedIndex,
  isCachedPjskFileValid,
  pjskFileSignature,
  pjskRevision,
  recordPjskRevision,
  recordVerifiedPjskFile,
} from './pjsk-verified-index';

function asset(digit: string) {
  const sha256 = digit.repeat(64);
  return { url: '/private/pjsk/assets/' + sha256 + '.mp3', bytes: 1, sha256 };
}
const original = asset('a');
const replacement = asset('b');
const newer = asset('c');
function media() {
  return {
    match: async () =>
      new Response('x', { headers: { 'Content-Length': '1' } }),
  } as unknown as Cache;
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await clearPjskVerifiedIndex();
  vi.unstubAllGlobals();
});

it('limits reads to requested URLs and writes to changed entries', async () => {
  const first = media();
  for (const file of [original, replacement, newer])
    recordVerifiedPjskFile(first, file);
  await flushPjskVerifiedIndex(first);

  const get = vi.spyOn(IDBObjectStore.prototype, 'get');
  const put = vi.spyOn(IDBObjectStore.prototype, 'put');
  const next = media();
  await hydratePjskVerifiedIndex(next, [original, original]);
  expect(get.mock.calls).toEqual([[original.url]]);
  recordVerifiedPjskFile(next, original);
  await flushPjskVerifiedIndex(next);
  expect(put).not.toHaveBeenCalled();
  const added = asset('e');
  recordVerifiedPjskFile(next, added);
  await flushPjskVerifiedIndex(next);
  expect(put.mock.calls).toEqual([[pjskFileSignature(added), added.url]]);
});

it('persists only local changes and loads signatures for both kinds of replacement', async () => {
  const first = media();
  recordPjskRevision(first, original, replacement);
  await flushPjskVerifiedIndex(first);
  const stale = media();
  await hydratePjskVerifiedIndex(stale, [original]);
  recordPjskRevision(first, original, newer);
  recordVerifiedPjskFile(first, newer);
  recordVerifiedPjskFile(stale, replacement);
  await Promise.all([
    flushPjskVerifiedIndex(first),
    flushPjskVerifiedIndex(stale),
  ]);

  const fresh = media();
  await hydratePjskVerifiedIndex(fresh, [
    original,
    { ...asset('d'), alternate: replacement },
  ]);
  expect(pjskRevision(fresh, original)).toEqual(newer);
  const verify = vi.fn(async () => false);
  expect(await isCachedPjskFileValid(fresh, newer, verify)).toBe(true);
  expect(await isCachedPjskFileValid(fresh, replacement, verify)).toBe(true);
  expect(verify).not.toHaveBeenCalled();
});

it('reads the legacy response once and keeps a cache miss invalidated across handles', async () => {
  const match = vi.fn(async () =>
    Response.json({
      version: 1,
      entries: {
        ['revision:' + original.url]: pjskFileSignature(replacement),
        [replacement.url]: pjskFileSignature(replacement),
      },
    }),
  );
  const remove = vi.fn(async () => true);
  vi.stubGlobal('caches', { has: async () => true, match, delete: remove });
  const first = media();
  await hydratePjskVerifiedIndex(first, [original]);
  expect(pjskRevision(first, original)).toEqual(replacement);
  const verify = vi.fn(async () => false);
  expect(await isCachedPjskFileValid(first, replacement, verify)).toBe(true);
  first.match = async () => undefined;
  expect(await isCachedPjskFileValid(first, replacement, verify)).toBe(false);
  await flushPjskVerifiedIndex(first);
  const next = media();
  await hydratePjskVerifiedIndex(next, [original]);
  expect(await isCachedPjskFileValid(next, replacement, verify)).toBe(false);
  expect(verify).toHaveBeenCalledTimes(1);
  expect(match).toHaveBeenCalledTimes(1);
  await clearPjskVerifiedIndex(next);
  expect(remove).toHaveBeenCalledWith('onlystory.pjsk-verified.v1');
  expect(pjskRevision(next, original)).toBeUndefined();
});

it('rolls back interrupted writes and verifies bytes if storage fails', async () => {
  const first = media();
  recordVerifiedPjskFile(first, replacement);
  recordPjskRevision(first, original, replacement);
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    const request = put.call(this, value, key);
    request.onsuccess = () => this.transaction.abort();
    return request;
  });
  await flushPjskVerifiedIndex(first);
  const next = media();
  await hydratePjskVerifiedIndex(next, [original, replacement]);
  expect(pjskRevision(next, original)).toBeUndefined();
  const verify = vi.fn(async () => true);
  expect(await isCachedPjskFileValid(next, replacement, verify)).toBe(true);
  await flushPjskVerifiedIndex(next);
  vi.stubGlobal('indexedDB', {
    open: () => {
      throw new DOMException('Denied', 'SecurityError');
    },
  });
  const denied = media();
  await hydratePjskVerifiedIndex(denied, [replacement]);
  expect(await isCachedPjskFileValid(denied, replacement, verify)).toBe(true);
  expect(verify).toHaveBeenCalledTimes(2);
  await flushPjskVerifiedIndex(denied);
});
