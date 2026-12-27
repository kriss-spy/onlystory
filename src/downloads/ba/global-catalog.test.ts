import { it, expect, vi } from 'vitest';
import { BaCatalogBatch } from './catalog-batch';
import { globalManifestUrl, loadGlobalCatalog } from './global-catalog';
it('retries a shared Global manifest timeout once and still validates the response', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(
      new Error('The operation was aborted due to timeout'),
    )
    .mockResolvedValue({});
  const batch = new BaCatalogBatch();
  const load = (signal: AbortSignal) =>
    batch.readGlobal(
      globalManifestUrl,
      {
        kind: 'ba-live',
        episodeId: 'ba-gl-1',
        group: 1,
        region: 'gl',
        gameVersion: '1',
        contentUrl: 'chapter',
        sceneUrl: 'scene',
      },
      {},
      signal,
      () => loadGlobalCatalog(read),
    );
  const controller = new AbortController();
  const first = load(controller.signal);
  const second = load(new AbortController().signal);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await expect(second).rejects.toThrow('do not match');
  expect(read).toHaveBeenCalledTimes(2);
  const canceled = vi
    .fn()
    .mockRejectedValue(new DOMException('Canceled', 'AbortError'));
  await expect(loadGlobalCatalog(canceled)).rejects.toThrow('Canceled');
  expect(canceled).toHaveBeenCalledTimes(1);
});
