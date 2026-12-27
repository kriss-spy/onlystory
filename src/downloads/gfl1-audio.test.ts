import { zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { episodes } from '../fixtures';
import { convertBrowserAudio } from './ba/convert';
import { extractAcbStreams, type AcbCueStream } from './gfl1/cri-acb';
import {
  clearGfl1SessionCaches,
  downloadDynamicGfl1Chapter,
} from './gfl1-live';

vi.mock('./ba/convert', () => ({ convertBrowserAudio: vi.fn() }));
vi.mock('./gfl1/cri-acb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gfl1/cri-acb')>()),
  extractAcbStreams: vi.fn(),
}));

function audioFixture() {
  clearGfl1SessionCaches();
  const streams = new Map<string, AcbCueStream>([
    [
      'Theme',
      { name: 'Theme', awbId: 0, format: 'adx', bytes: Uint8Array.of(1) },
    ],
    [
      'Outro',
      { name: 'Outro', awbId: 1, format: 'hca', bytes: Uint8Array.of(2) },
    ],
  ]);
  // Reuse the same objects even across resets to exercise session isolation.
  vi.mocked(extractAcbStreams).mockReturnValue(streams);
  const bank = zipSync({ 'BGM.acb': Uint8Array.of(0) });
  const manifest = {
    BaseAssetBundles: [],
    bytesData: [
      { fileName: 'BGM.acb', resname: 'music', sizeCompress: bank.length },
    ],
  };
  const files = new Map<string, Response>();
  const cache = {
    match: async (url: string) => files.get(url)?.clone(),
    put: async (url: string, response: Response) => {
      files.set(url, response);
    },
  };
  const convert = vi.fn(async (_format: string, bytes: Uint8Array) =>
    Uint8Array.of(bytes[0] + 10),
  );
  const download = (
    converter: typeof convert | null = convert,
    cue = 'Theme',
    signal = new AbortController().signal,
  ) =>
    downloadDynamicGfl1Chapter(
      { ...episodes.find((e) => e.game === 'gfl1')!, id: 'gfl1-live-' + cue },
      cache as unknown as Cache,
      signal,
      undefined,
      {
        convertAudio: converter ?? undefined,
        fetchImpl: async (url) => {
          if (String(url).endsWith('.json')) return Response.json(manifest);
          if (String(url).endsWith('.dat'))
            return new Response(new Uint8Array(bank));
          return new Response(
            String(url).endsWith('profiles.txt')
              ? 'black'
              : `()||<BGM>${cue}</BGM>:Hello!\n`,
          );
        },
      },
    );
  return { files, cache, convert, download };
}

it('reuses desktop audio only for the same session, stream and converter', async () => {
  const { download, convert } = audioFixture();
  const [theme] = await download();
  expect(theme).toMatch(/^\/private\/gfl1\/audio\/[a-f0-9]{20}\.ogg$/);
  expect((await download(convert, 'theme'))[0]).toBe(theme);
  const [outro] = await download(convert, 'Outro');
  expect(outro).not.toBe(theme);
  expect(convert.mock.calls).toEqual([
    ['adx', Uint8Array.of(1)],
    ['hca', Uint8Array.of(2)],
  ]);
  const other = vi.fn(async () => Uint8Array.of(42));
  expect((await download(other))[0]).not.toBe(theme);
  expect((await download())[0]).toBe(theme);
  expect(convert).toHaveBeenCalledTimes(2);
  clearGfl1SessionCaches();
  expect((await download())[0]).toBe(theme);
  expect(convert).toHaveBeenCalledTimes(3);
});

it('discards late conversion results when the session resets mid-download', async () => {
  const { download, convert } = audioFixture();
  convert.mockImplementationOnce(async () => {
    clearGfl1SessionCaches();
    return Uint8Array.of(42);
  });
  const [previous] = await download();
  const [current] = await download();
  expect(current).not.toBe(previous);
  expect((await download())[0]).toBe(current);
  expect(convert).toHaveBeenCalledTimes(2);
});

it('retries a failed bridge after eviction and hashes the replacement output', async () => {
  const { download, files, convert } = audioFixture();
  const [old] = await download();
  expect(files.delete(old)).toBe(true);
  convert.mockRejectedValueOnce(new Error('bridge disconnected'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(await download()).toHaveLength(1);
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
  convert.mockResolvedValueOnce(Uint8Array.of(99));
  const [fresh] = await download();
  expect(fresh).not.toBe(old);
  expect(await files.get(fresh)?.clone().bytes()).toEqual(Uint8Array.of(99));
  expect((await download())[0]).toBe(fresh);
  expect(convert).toHaveBeenCalledTimes(3);
});

it('does not publish an aborted cache write or finish a cancelled warm lookup', async () => {
  const { download, cache, convert } = audioFixture();
  const controller = new AbortController();
  const put = cache.put;
  cache.put = async (url, response) => {
    await put(url, response);
    if (url.endsWith('.ogg')) controller.abort();
  };
  await expect(
    download(convert, 'Theme', controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  const [url] = await download();
  expect(convert).toHaveBeenCalledTimes(2);
  const next = new AbortController();
  const match = cache.match;
  cache.match = async (key) => {
    if (key === url) next.abort();
    return match(key);
  };
  await expect(download(convert, 'Theme', next.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(convert).toHaveBeenCalledTimes(2);
});

it('keeps the browser source-keyed cache separate when the desktop bridge is absent', async () => {
  const { download, convert } = audioFixture();
  const [native] = await download();
  vi.mocked(convertBrowserAudio).mockResolvedValue(Uint8Array.of(5));
  const [web] = await download(null);
  expect(web).toMatch(/\/web-v1-[a-f0-9]{20}\.ogg$/);
  expect((await download(null))[0]).toBe(web);
  expect(convertBrowserAudio).toHaveBeenCalledOnce();
  expect((await download())[0]).toBe(native);
  expect(convert).toHaveBeenCalledOnce();
});
