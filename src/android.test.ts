import { afterEach, expect, it, vi } from 'vitest';
import { createAndroidCache, fetchAndroidSource } from './android';

afterEach(() => vi.unstubAllGlobals());

it('publishes bounded native chunks and keeps revision queries distinct on restart', async () => {
  vi.stubGlobal('location', new URL('https://localhost/downloads'));
  const files = new Map<string, Uint8Array>();
  const pending = new Map<string, number[]>();
  const store: Parameters<typeof createAndroidCache>[0] = {
    async putMedia({ key, append, base64, complete }) {
      expect(base64.length).toBeLessThanOrEqual(256 * 1024);
      if (!append) pending.set(key, []);
      for (const c of atob(base64)) pending.get(key)!.push(c.charCodeAt(0));
      if (complete) files.set(key, new Uint8Array(pending.get(key)!));
    },
    async getMedia({ key }) {
      const data = files.get(key);
      return {
        bytes: data?.length ?? 0,
        contentType: 'audio/ogg',
        url: data ? key : undefined,
      };
    },
    async removeMedia({ key }) {
      files.delete(key);
    },
    async listMedia() {
      return { keys: [...files.keys()], sizes: {} };
    },
  };
  vi.stubGlobal(
    'fetch',
    async (url: string) => new Response(files.get(url)!.slice()),
  );
  const path = '/private/chapter.ogg?v=2';
  const data = new Uint8Array(500000).fill(255);
  await createAndroidCache(store).put(path, new Response(data));
  const cache = createAndroidCache(store);
  expect(await cache.match('/private/chapter.ogg?v=1')).toBeUndefined();
  const file = await cache.match(path);
  expect(file?.headers.get('Content-Type')).toBe('audio/ogg');
  expect(file?.headers.get('Content-Length')).toBe(String(data.length));
  expect(
    new Uint8Array(await file!.arrayBuffer()).every((b) => b === 255),
  ).toBe(true);
  expect((await cache.keys())[0].url).toBe('https://localhost' + path);
  expect(await cache.delete(path)).toBe(true);
  expect(await cache.match(path)).toBeUndefined();
});

const github =
  'https://raw.githubusercontent.com/gf-data-tools/gf-data-us/main/version.json';

it.each(['timeout', 'html', 'short', 'oversize', 'partial', 'direct'])(
  'validates the GitHub response and releases each temporary file (%s)',
  async (mode) => {
    const order: string[] = [];
    const plugin: Parameters<typeof fetchAndroidSource>[0] = {
      async fetchAllowlisted({ url, maxBytes, mirror }) {
        expect(url).toBe(github);
        expect(maxBytes).toBe(12);
        const token = mirror ? 'mirror' : 'direct';
        order.push(token);
        if (!mirror && mode === 'timeout') throw Error('Read timed out');
        return {
          token,
          url: token,
          status: !mirror && mode === 'partial' ? 206 : 200,
          contentType: 'text/plain',
          pinnedVersion: mirror ? 'v1' : undefined,
        };
      },
      async release({ token }) {
        order.push('release ' + token);
      },
    };
    const direct = { html: '<html>', short: '', oversize: 'x'.repeat(13) }[
      mode as 'html' | 'short' | 'oversize'
    ];
    vi.stubGlobal(
      'fetch',
      async (url: string) =>
        new Response(url === 'direct' && direct != null ? direct : '{"id":1}'),
    );
    const result = await fetchAndroidSource(plugin, github, {
      maxBytes: 12,
      validate(bytes, mirror, version) {
        expect(version).toBe(mirror ? 'v1' : undefined);
        JSON.parse(new TextDecoder().decode(bytes));
      },
    });
    expect(new TextDecoder().decode(result.bytes)).toBe('{"id":1}');
    expect(order).toEqual([
      'direct',
      ...(mode === 'timeout' ? [] : ['release direct']),
      ...(mode === 'direct' ? [] : ['mirror', 'release mirror']),
    ]);
  },
);

it('never retries cancellation, arbitrary non-GitHub transfers, or custom configuration through a mirror', async () => {
  const failure = Error('offline');
  const plugin = {
    fetchAllowlisted: vi.fn().mockRejectedValue(failure),
    release: vi.fn(),
  };
  const validate = vi.fn();
  await expect(
    fetchAndroidSource(plugin, 'https://storage.sekai.best/scene.json', {
      validate,
    }),
  ).rejects.toBe(failure);
  await expect(fetchAndroidSource(plugin, github)).rejects.toBe(failure);
  const canceled = Object.assign(Error('cancelled'), { code: 'ABORTED' });
  plugin.fetchAllowlisted.mockRejectedValueOnce(canceled);
  await expect(fetchAndroidSource(plugin, github, { validate })).rejects.toBe(
    canceled,
  );
  const controller = new AbortController();
  plugin.fetchAllowlisted.mockImplementationOnce(async () => {
    controller.abort();
    return { token: 'cancelled', url: 'local' };
  });
  await expect(
    fetchAndroidSource(plugin, github, { validate, signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(plugin.fetchAllowlisted).toHaveBeenCalledTimes(4);
  expect(plugin.release).toHaveBeenCalledWith({ token: 'cancelled' });
  expect(validate).not.toHaveBeenCalled();
});
