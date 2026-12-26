import { afterEach, expect, test, vi } from 'vitest';
import type { Episode } from '../model';
import { estimateDownloads } from './estimate';

vi.mock('./providers', () => ({ isBaImport: () => true }));
vi.mock('./ba-catalog', () => ({
  loadBaRecipe: async ({ id }: Episode) => ({
    inputs: [{ id: 1, sha256: 'source', bytes: 30 }],
    outputs: [
      { input: 1, url: '/shared', selector: id === 'different' ? 2 : 1 },
      { input: 1, url: '/shared', selector: 1 },
    ],
  }),
}));

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const media = vi.fn(async () => new Response('abc'));
  const validReceipt = () =>
    Response.json({
      bytes: 3,
      sha256:
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    });
  const receipt = vi.fn(async (): Promise<Response | undefined> =>
    validReceipt(),
  );
  vi.stubGlobal('caches', {
    open: async (name: string) => ({
      match: name === 'onlystory.media.v1' ? media : receipt,
    }),
  });
  return { receipt, media, validReceipt };
}

const estimate = (signal = new AbortController().signal, second = 'second') =>
  estimateDownloads([{ id: 'first' }, { id: second }] as Episode[], signal);

test('shares in-flight and completed BA checks only within the current estimate', async () => {
  const { receipt, media } = fixture();
  await expect(estimate()).resolves.toMatchObject({
    bytes: 0,
    reusedBytes: 30,
  });
  expect(receipt).toHaveBeenCalledTimes(1);
  expect(media).toHaveBeenCalledTimes(1);

  // A new estimate must detect a same-length replacement.
  media.mockImplementationOnce(async () => new Response('bad'));
  await expect(estimate()).resolves.toMatchObject({
    bytes: 30,
    reusedBytes: 0,
  });
  expect(receipt).toHaveBeenCalledTimes(2);
  expect(media).toHaveBeenCalledTimes(2);
});

test('any missing output keeps its shared original in the download', async () => {
  const { receipt, validReceipt } = fixture();
  // A different selector at the same URL still needs its own receipt.
  receipt
    .mockResolvedValueOnce(validReceipt())
    .mockResolvedValueOnce(undefined);
  await expect(estimate(undefined, 'different')).resolves.toMatchObject({
    bytes: 30,
    reusedBytes: 0,
  });
  expect(receipt).toHaveBeenCalledTimes(2);
});

test('cancellation and failed receipt reads do not poison a retry', async () => {
  const controller = new AbortController();
  const { receipt } = fixture();
  receipt.mockImplementationOnce(async () => {
    controller.abort();
    return undefined;
  });
  await expect(estimate(controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  receipt.mockRejectedValueOnce(new Error('read failed'));
  await expect(estimate()).rejects.toThrow('read failed');
  await expect(estimate()).resolves.toMatchObject({
    bytes: 0,
    reusedBytes: 30,
  });
  expect(receipt).toHaveBeenCalledTimes(3);
});
