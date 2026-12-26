import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { missingPjskInstallations } from './pjsk-startup';

const origin = 'https://reader.test';
const paths = Array.from(
  { length: 1024 },
  (_, i) =>
    '/private/pjsk/' +
    (i % 2 ? 'remote/' : 'assets/') +
    i.toString(16).padStart(64, '0') +
    (i % 2 ? '.mp3' : '.model3.json'),
);
const keys = paths.map((path) => new Request(origin + path));
const chapters = new Map([['story', paths]]);
const active = () => true;
const hit = new Response('cached');
const alias = '/private/shared/audio.mp3';
const index = '/private/shared/index.json';

beforeEach(() => {
  vi.stubGlobal('location', new URL(origin));
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

function storage() {
  const match = vi.fn(async (path: string): Promise<Response | undefined> =>
    path === index ? Response.json({ aliases: { [paths[1]]: alias } }) : hit,
  );
  const enumerate = vi.fn(async () => keys);
  const cache = { match, keys: enumerate } as unknown as Cache;
  return { cache, match, enumerate };
}

it('uses a single snapshot only for exact headerless same-origin GET hits', async () => {
  const { cache, match, enumerate } = storage();
  const manifest = '/private/pjsk/installations/story.json';
  const revision = paths[4] + '?rev=2';
  enumerate.mockResolvedValue([
    new Request(origin + paths[0], { headers: { 'X-Voice': 'ja' } }),
    new Request('https://other.test' + paths[1]),
    new Request(origin + paths[2], { method: 'POST' }),
    new Request(origin + paths[3] + '?rev=1'),
    ...keys.slice(4),
    new Request(origin + manifest),
    new Request(origin + revision),
  ]);
  match.mockImplementation(async (path) => {
    if (path === paths[1]) return undefined;
    if (path === index)
      return Response.json({ aliases: { [paths[1]]: alias } });
    return hit;
  });
  const files = new Map([['story', [manifest, ...paths, revision]]]);
  expect(await missingPjskInstallations(cache, files, active)).toEqual([]);
  expect(enumerate).toHaveBeenCalledOnce();
  expect(match.mock.calls.flat().filter((path) => path !== index)).toEqual([
    manifest,
    paths[0],
    paths[1],
    alias,
    paths[2],
    paths[3],
    revision,
  ]);
});

it('skips enumeration for a small install even with many shared references', async () => {
  const { cache, match, enumerate } = storage();
  const files = new Map(paths.map((id) => [id, [paths[0]]]));
  expect(await missingPjskInstallations(cache, files, active)).toEqual([]);
  expect(enumerate).not.toHaveBeenCalled();
  expect(match).toHaveBeenCalledOnce();
});

it.each(['rejected', 'oversized'])(
  'falls back on a %s enumeration',
  async (mode) => {
    const { cache, match, enumerate } = storage();
    if (mode === 'rejected') enumerate.mockRejectedValue(Error('unavailable'));
    else enumerate.mockResolvedValue(Array(70000).fill(keys[0]));
    expect(await missingPjskInstallations(cache, chapters, active)).toEqual([]);
    expect(match).toHaveBeenCalledTimes(paths.length);
  },
);

it('checks snapshot misses live and rechecks deletions and reinstalls on the next scan', async () => {
  const { cache, match, enumerate } = storage();
  const files = new Map<string, string[]>([
    ...chapters,
    ['shared', [paths[0]]],
    ['other', [paths[2]]],
  ]);
  expect(await missingPjskInstallations(cache, files, active)).toEqual([]);
  enumerate.mockResolvedValue(keys.slice(1));
  match.mockResolvedValueOnce(undefined);
  expect(await missingPjskInstallations(cache, files, active)).toEqual([
    'story',
    'shared',
  ]);
  expect(await missingPjskInstallations(cache, files, active)).toEqual([]);
  expect(
    match.mock.calls.flat().filter((url) => url === paths[0]),
  ).toHaveLength(2);
});

it('stops when unmounted during enumeration or an individual lookup', async () => {
  const { cache, match, enumerate } = storage();
  let mounted = true;
  enumerate.mockImplementationOnce(async () => {
    mounted = false;
    return [];
  });
  await missingPjskInstallations(cache, chapters, () => mounted);
  expect(match).not.toHaveBeenCalled();
  mounted = true;
  match.mockImplementationOnce(async () => {
    mounted = false;
    return hit;
  });
  await missingPjskInstallations(
    cache,
    new Map([['small', paths.slice(0, 3)]]),
    () => mounted,
  );
  expect(match).toHaveBeenCalledOnce();
});
