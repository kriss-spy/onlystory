import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createMediaRefresh, mediaLimit } from './pjsk-media-refresh';
import { PjskSourceChangedError } from './pjsk-recipe';
import { readPjskRevision, revisionPath } from './pjsk-playback-files';
import { pjskRevision, recordPjskRevision } from './pjsk-verified-index';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../android', () => ({
  get android() {
    return platform.android;
  },
  fetchPjsk: (url: string, init: RequestInit) => fetch(url, init),
}));

const body = new TextEncoder().encode('ID3-updated-media');
const digest = (algorithm: string) =>
  createHash(algorithm).update(body).digest('hex');
const root = 'https://storage.sekai.best/sekai-jp-assets/';
const key = 'sound/scenario/voice/example/';
const voice = (name: string) => ({
  sourceUrl: root + key + name + '.mp3',
  url: '/private/pjsk/remote/' + 'b'.repeat(64) + '.mp3',
  bytes: 5,
  sha256: null,
  md5: '0'.repeat(32),
});
const entry = (name: string, etag = digest('md5'), size = body.length) =>
  `<Contents><Key>${key}${name}.mp3</Key><Size>${size}</Size><ETag>"${etag}"</ETag></Contents>`;
const listing = (entries: string) =>
  new Response('<ListBucketResult>' + entries + '</ListBucketResult>');
const signal = new AbortController().signal;

afterEach(() => {
  platform.android = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('verifies changed clips against one listing and stores their actual content addresses', async () => {
  const fetcher = vi.fn(async () => listing(entry('a') + entry('b')));
  vi.stubGlobal('fetch', fetcher);
  const refresh = createMediaRefresh();
  const [a, b] = await Promise.all(
    ['a', 'b'].map((name) => refresh(voice(name), body, signal)),
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(
    root + '?list-type=2&prefix=' + encodeURIComponent(key),
    expect.objectContaining({ credentials: 'omit' }),
  );
  expect(a.url).toBe('/private/pjsk/assets/' + digest('sha256') + '.mp3');
  expect(a.url).toBe(b.url);
  expect(a.bytes).toBe(body.length);
  const cache = {} as Cache;
  recordPjskRevision(cache, voice('a'), a);
  expect(pjskRevision(cache, voice('a'))).toEqual(a);
});

it('distinguishes an unreachable listing from a changed clip', async () => {
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('Connection timed out');
  });
  await expect(createMediaRefresh()(voice('a'), body, signal)).rejects.toThrow(
    'Network error (storage.sekai.best): Connection timed out',
  );
});

it('allows a queued Android texture listing to use its native network timeout', async () => {
  platform.android = true;
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const key = 'live2d/model/v1/main/21_miku/model.2048/texture_00.png';
  const bucket = 'https://storage.sekai.best/sekai-live2d-assets/';
  const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const md5 = createHash('md5').update(bytes).digest('hex');
  const fetcher = vi.fn(async () =>
    listing(
      `<Contents><Key>${key}</Key><Size>${bytes.length}</Size><ETag>&#34;${md5}&#34;</ETag></Contents>`,
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const texture = {
    url: '/private/pjsk/assets/' + 'b'.repeat(64) + '.png',
    sourceUrl: bucket + key,
    sha256: 'b'.repeat(64),
    bytes: 7,
  };
  const updated = await createMediaRefresh()(texture, bytes, signal);
  expect(updated.bytes).toBe(bytes.length);
  expect(updated.url).toBe(
    '/private/pjsk/assets/' +
      createHash('sha256').update(bytes).digest('hex') +
      '.png',
  );
  expect(fetcher).toHaveBeenCalledWith(
    bucket + '?list-type=2&prefix=' + encodeURIComponent(key),
    expect.objectContaining({ credentials: 'omit' }),
  );
  expect(timeout).not.toHaveBeenCalled();
});

it.each([
  new Error('ENOSPC'),
  Object.assign(new Error('Reader closed.'), { code: 'ABORTED' }),
])(
  'preserves native listing failures instead of reporting a changed file (%#)',
  async (failure) => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(createMediaRefresh()(voice('a'), body, signal)).rejects.toBe(
      failure,
    );
  },
);

it('only stops a shared listing when the last waiting file is canceled', async () => {
  let pending!: AbortSignal;
  vi.stubGlobal('fetch', (_: string, options: RequestInit) => {
    pending = options.signal!;
    return new Promise<Response>((_, reject) => {
      pending.addEventListener('abort', () => reject(pending.reason));
    });
  });
  const refresh = createMediaRefresh();
  const first = new AbortController();
  const second = new AbortController();
  const requests = Promise.allSettled([
    refresh(voice('a'), body, first.signal),
    refresh(voice('b'), body, second.signal),
  ]);
  first.abort();
  expect(pending.aborted).toBe(false);
  second.abort();
  expect(pending.aborted).toBe(true);
  expect(await requests).toMatchObject([
    { status: 'rejected', reason: { name: 'AbortError' } },
    { status: 'rejected', reason: { name: 'AbortError' } },
  ]);
});

it.each([
  entry('other'),
  entry('a', '0'.repeat(32)),
  entry('a', undefined, 5),
  entry('a') + entry('a'),
  entry('a', digest('md5') + '-2'),
])(
  'rejects inconsistent, missing or ambiguous media metadata %#',
  async (xml) => {
    vi.stubGlobal('fetch', async () => listing(xml));
    await expect(
      createMediaRefresh()(voice('a'), body, signal),
    ).rejects.toBeInstanceOf(PjskSourceChangedError);
  },
);

it('keeps scripts and model settings pinned and rejects HTML and oversize bodies', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const refresh = createMediaRefresh();
  const f = voice('a');
  for (const ext of ['asset', 'json', 'moc3']) {
    const other = {
      ...f,
      url: f.url.replace('.mp3', '.' + ext),
      sourceUrl: root + 'scene.' + ext,
    };
    expect(mediaLimit(other)).toBe(f.bytes);
    await expect(refresh(other, body, signal)).rejects.toBeInstanceOf(
      PjskSourceChangedError,
    );
  }
  await expect(
    refresh(f, new TextEncoder().encode('<html>'), signal),
  ).rejects.toBeInstanceOf(PjskSourceChangedError);
  const huge = new Uint8Array(mediaLimit(f) + 1);
  huge.set(body);
  await expect(refresh(f, huge, signal)).rejects.toBeInstanceOf(
    PjskSourceChangedError,
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it('limits local revision pointers to content-addressed JSON files', async () => {
  const text = '/private/pjsk/assets/' + 'c'.repeat(64) + '.json';
  const cache = {
    match: async (url: string) =>
      url === revisionPath(text)
        ? Response.json({ text, program: 'https://example.org/file.json' })
        : undefined,
  } as unknown as Cache;
  await expect(readPjskRevision(cache, text)).rejects.toThrow(
    'Invalid chapter media revision',
  );
});
