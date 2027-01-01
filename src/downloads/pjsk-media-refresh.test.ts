import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createMediaRefresh, mediaLimit } from './pjsk-media-refresh';
import { PjskSourceChangedError } from './pjsk-recipe';
import { readPjskRevision, revisionPath } from './pjsk-playback-files';
import { pjskRevision, recordPjskRevision } from './pjsk-verified-index';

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

afterEach(() => vi.unstubAllGlobals());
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
