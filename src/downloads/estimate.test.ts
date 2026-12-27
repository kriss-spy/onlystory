import { afterEach, expect, test, vi } from 'vitest';
import { estimateDownloads } from './estimate';
import type { Episode } from '../model';

vi.mock('./providers', () => ({ isBaImport: () => false }));
vi.mock('./pjsk', () => ({
  loadPjskRecipe: async (episode: Episode) => ({
    scenario: { url: `/private/${episode.id}`, bytes: 4 },
    media: {
      files: [
        {
          url: '/private/shared',
          bytes: 8,
          sourceUrl: 'https://source.test/shared',
        },
        {
          url: '/private/cached',
          bytes: 2,
          sourceUrl: 'https://source.test/cached',
        },
        { url: '/private/generated', bytes: 9 },
      ],
    },
    extraFiles: episode.assets.map((url) => ({ url, bytes: 1 })),
  }),
}));

function pinned(id: string, assets: string[] = []) {
  return { id, assets, acquisition: 'pinned' } as Episode;
}

function stubCache(
  lookup: (path: string) => Promise<Response | undefined>,
  keys: () => Promise<string[]> = async () => ['/private/shared/index.json'],
  usage = 1000,
) {
  vi.stubGlobal('navigator', {
    storage: { estimate: async () => ({ usage }) },
  });
  vi.stubGlobal('location', { href: 'http://localhost/' });
  const match = vi.fn(async (path: string) =>
    path === '/private/shared/index.json'
      ? Response.json({ aliases: { '/private/shared': '/private/digest' } })
      : lookup(path),
  );
  vi.stubGlobal('caches', { open: async () => ({ match, keys }) });
  return match;
}

afterEach(() => vi.unstubAllGlobals());

test('selection estimates unique incremental pinned bytes and already cached bytes across stories', async () => {
  const match = stubCache(async (path) =>
    path === '/private/cached' ? new Response('ok') : undefined,
  );
  const episodes = [pinned('first', ['/private/shared']), pinned('second')];
  expect(
    await estimateDownloads(episodes, new AbortController().signal),
  ).toEqual({
    bytes: 16,
    reusedBytes: 2,
    files: 4,
    unknownFiles: 0,
    originals: false,
  });
  expect(
    match.mock.calls.filter(([url]) => url === '/private/shared'),
  ).toHaveLength(1);
});

test('changed selections see new direct and alias hits and subsequent removals', async () => {
  const cached = new Set<string>();
  const keys = vi.fn(async () => [...cached]);
  const match = stubCache(
    async (url) => (cached.has(url) ? new Response() : undefined),
    keys,
  );
  const signal = new AbortController().signal;
  const first = pinned('first');
  expect(await estimateDownloads([first, first], signal)).toMatchObject({
    bytes: 14,
    reusedBytes: 0,
    files: 3,
  });
  expect(keys).toHaveBeenCalledTimes(1);
  expect(match).not.toHaveBeenCalled();
  cached.add('/private/digest');
  cached.add('/private/second');
  expect(
    await estimateDownloads([first, pinned('second')], signal),
  ).toMatchObject({
    bytes: 6,
    reusedBytes: 12,
    files: 4,
  });
  cached.clear();
  cached.add('/private/shared');
  match.mockClear();
  expect(await estimateDownloads([first], signal)).toMatchObject({
    bytes: 6,
    reusedBytes: 8,
    files: 3,
  });
  expect(match).not.toHaveBeenCalledWith('/private/digest');
  expect(keys).toHaveBeenCalledTimes(2);
});

test('an unavailable key list falls back to checking each URL', async () => {
  const keys = vi.fn(async () => {
    throw Error('Unavailable');
  });
  stubCache(async () => new Response(), keys);
  expect(
    await estimateDownloads(
      [pinned('first'), pinned('second')],
      new AbortController().signal,
    ),
  ).toMatchObject({ bytes: 0, reusedBytes: 18, files: 4 });
  expect(keys).toHaveBeenCalledTimes(1);
});

test('large repeated recipes check each URL once with bounded concurrency', async () => {
  const keys = vi.fn(async () => []);
  let active = 0;
  let peak = 0;
  const urls = Array.from({ length: 1024 }, (_, i) => `/private/extra/${i}`);
  let lookups = 0;
  stubCache(
    async (url) => {
      if (url.startsWith('/private/extra/')) lookups++;
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return undefined;
    },
    keys,
    1e9,
  );
  const episode = pinned('large', [...urls, ...urls]);
  expect(
    await estimateDownloads([episode, episode], new AbortController().signal),
  ).toEqual({
    bytes: 14 + urls.length,
    reusedBytes: 0,
    files: 3 + urls.length,
    unknownFiles: 0,
    originals: false,
  });
  expect(lookups).toBe(urls.length);
  expect(keys).not.toHaveBeenCalled();
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(8);
});

test('canceling a large recipe stops new batches of media lookups', async () => {
  const controller = new AbortController();
  const urls = Array.from({ length: 100 }, (_, i) => `/private/extra/${i}`);
  const match = stubCache(async () => {
    await Promise.resolve();
    controller.abort();
    return new Response();
  });
  await expect(
    estimateDownloads([pinned('first', urls)], controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(match.mock.calls.length).toBeLessThanOrEqual(8);
});

test('canceling selection abandons estimates before loading acquisition recipes', async () => {
  vi.stubGlobal('caches', { open: async () => ({}) });
  const controller = new AbortController();
  controller.abort();
  await expect(
    estimateDownloads([pinned('first')], controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
