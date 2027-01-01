import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convertBaMedia, convertBrowserAudio } from './ba/convert';

const plugin = vi.hoisted(() => ({
  begin: vi.fn(async (_options: unknown) => ({ token: 'job' })),
  append: vi.fn(async (_options: { index: number; data: string }) => {}),
  convert: vi.fn(async () => ({ url: 'https://localhost/movie', bytes: 3 })),
  close: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => plugin }));

beforeEach(() => {
  vi.stubGlobal('window', { onlystoryDesktop: { platform: 'android' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(Uint8Array.of(1, 2, 3))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('sends CRI audio to Android in bounded chunks and reads binary output', async () => {
  const bytes = new Uint8Array(192 * 1024 + 2);
  bytes.set([255, 253], bytes.length - 2);
  const result = await convertBrowserAudio(
    'hca',
    bytes,
    new AbortController().signal,
  );
  expect(result).toEqual(Uint8Array.of(1, 2, 3));
  expect(plugin.begin).toHaveBeenCalledWith({
    kind: 'hca',
    count: 1,
    visualOnly: false,
  });
  expect(plugin.append).toHaveBeenCalledTimes(2);
  const [first, last] = plugin.append.mock.calls;
  expect(first[0].data.length).toBe(256 * 1024);
  expect(atob(last[0].data)).toBe('\xff\xfd');
  expect(plugin.close).toHaveBeenCalledWith({ token: 'job' });
});

it.each(['/private/ba-live/movie.mp4', '/private/ba-jp/movie.mp4'])(
  'routes BA video through native conversion for %s',
  async (output) => {
    await convertBaMedia(
      {
        output,
        kind: 'video',
        visualOnly: true,
        inputs: [{ bytes: Uint8Array.of(0), name: 'movie.mp4' }],
      },
      new AbortController().signal,
    );
    expect(plugin.begin).toHaveBeenCalledWith({
      kind: 'video',
      output,
      count: 1,
      visualOnly: true,
    });
  },
);

it('rejects a truncated native response and removes its temporary files', async () => {
  plugin.convert.mockResolvedValueOnce({
    url: 'https://localhost/truncated',
    bytes: 4,
  });
  await expect(
    convertBrowserAudio('adx', Uint8Array.of(1), new AbortController().signal),
  ).rejects.toThrow(/Incomplete/);
  expect(plugin.close).toHaveBeenCalledWith({ token: 'job' });
});

it('stops an aborted transfer before starting the encoder', async () => {
  const abort = new AbortController();
  plugin.append.mockImplementationOnce(async () => abort.abort());
  await expect(
    convertBrowserAudio('hca', Uint8Array.of(0), abort.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(plugin.close).toHaveBeenCalledWith({ token: 'job' });
  expect(plugin.convert).not.toHaveBeenCalled();
});
