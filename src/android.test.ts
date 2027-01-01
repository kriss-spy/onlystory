import { afterEach, expect, it, vi } from 'vitest';
import { createAndroidCache } from './android';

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
