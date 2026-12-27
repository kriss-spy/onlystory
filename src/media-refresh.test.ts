import { afterEach, expect, test, vi } from 'vitest';
import { canonicalMediaPath, migrateMediaCache } from './media-storage';

const index = '/private/shared/index.json';
const response = (target: string) =>
  Response.json({ version: 1, aliases: { '/old': target } });

function fixture() {
  vi.stubGlobal('location', { href: 'http://localhost/' });
  const put = vi.fn(async (_key: string, _value: Response) => {});
  const match = vi.fn(async (_key: string) => response('/cached'));
  const keys = vi.fn(async () => []);
  const cache = { match, put, keys } as unknown as Cache;
  vi.stubGlobal('caches', { open: async () => cache });
  return { cache, match, put, keys };
}
afterEach(() => vi.unstubAllGlobals());

test('offline fallback reads the current cache only after acquiring the exclusive library lock', async () => {
  const { cache, match, put } = fixture();
  let locked = false;
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        name: string,
        options: LockOptions,
        work: () => Promise<void>,
      ) => {
        if (name !== 'onlystory:media-library') return work();
        expect(options.mode).toBe('exclusive');
        locked = true;
        try {
          await work();
        } finally {
          locked = false;
        }
      },
    },
  });
  const fetchLocks: boolean[] = [];
  vi.stubGlobal('fetch', async () => {
    fetchLocks.push(locked);
    throw Error('offline');
  });
  match.mockImplementation(async () => {
    expect(locked).toBe(true);
    return response('/current');
  });
  await migrateMediaCache();
  expect(fetchLocks).toEqual([false]);
  expect(match).toHaveBeenCalledWith(index);
  expect(put).toHaveBeenCalledOnce();
  expect(await canonicalMediaPath(cache, '/old')).toBe('/current');
});

test('without Web Locks refreshes stay ordered and recover after a failed write', async () => {
  const { cache, put, keys } = fixture();
  vi.stubGlobal('navigator', {});
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const fetcher = vi.fn(async () => response('/last'));
  fetcher.mockResolvedValueOnce(response('/first'));
  vi.stubGlobal('fetch', fetcher);
  put.mockImplementationOnce(async () => {
    await pending;
    throw Error('quota');
  });
  const first = migrateMediaCache();
  await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());
  const second = migrateMediaCache();
  expect(fetcher).toHaveBeenCalledOnce();
  resume();
  await expect(first).rejects.toThrow('quota');
  await second;
  expect(keys).toHaveBeenCalledOnce();
  expect(await canonicalMediaPath(cache, '/old')).toBe('/last');
});

test('HTTP errors, invalid JSON and failed publication leave installed aliases and files alone', async () => {
  const { cache, match, put, keys } = fixture();
  const fetcher = vi.fn(async () => response('/installed'));
  vi.stubGlobal('fetch', fetcher);
  await migrateMediaCache();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await migrateMediaCache();
  fetcher.mockResolvedValueOnce(new Response('<html>'));
  await migrateMediaCache();
  fetcher.mockResolvedValueOnce(
    Response.json({ version: 1, aliases: { '/old': 1 } }),
  );
  await migrateMediaCache();
  fetcher.mockResolvedValueOnce(Response.json({ version: 2, aliases: {} }));
  await migrateMediaCache();
  fetcher.mockResolvedValueOnce(
    new Response('{', { headers: { 'Content-Type': 'application/json' } }),
  );
  await expect(migrateMediaCache()).rejects.toThrow();
  fetcher.mockResolvedValueOnce(response('/uncommitted'));
  put.mockRejectedValueOnce(Error('quota'));
  await expect(migrateMediaCache()).rejects.toThrow('quota');
  expect(match).not.toHaveBeenCalled();
  expect(put).toHaveBeenCalledTimes(2);
  expect(keys).toHaveBeenCalledOnce();
  expect(await canonicalMediaPath(cache, '/old')).toBe('/installed');
});
