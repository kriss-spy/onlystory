import { afterEach, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { sha256 } from './output-cache.mjs';
import spec from '../../../desktop/ba-russian.json';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('installs the newest compatible release, keeps it after a bad update and restores it offline', async () => {
  const zip = new Uint8Array(
    zipSync({
      'onlystory-ru-translation/manifest.json': strToU8(
        JSON.stringify({ version: '1.10.0' }),
      ),
      'onlystory-ru-translation/ru/index.json': strToU8(
        JSON.stringify({ groups: [], titles: {}, names: {}, collections: {} }),
      ),
    }),
  );
  const digest = await sha256(zip);
  const assets = ['1.2.0', '1.10.0', '2.0.0', '1.10.1-beta'].map((version) => ({
    name: 'Onlystory-BA-ru-' + version + '.zip',
    digest: 'sha256:' + digest,
    state: 'uploaded',
    size: zip.length,
  }));
  const fetch = vi.fn(async () =>
    Response.json({
      tag_name: spec.tag,
      published_at: '2026-12-29',
      draft: false,
      prerelease: false,
      assets,
    }),
  );
  const downloadBaRussian = vi.fn(async () => zip);
  let saved: Response | undefined;
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('window', { onlystoryDesktop: { downloadBaRussian } });
  vi.stubGlobal('caches', {
    match: async () => saved?.clone(),
    open: async () => ({
      put: async (_key: string, value: Response) => {
        saved = value;
      },
    }),
  });
  const reader = await import('./russian');
  await reader.installRussianPack();
  expect(downloadBaRussian).toHaveBeenCalledWith('1.10.0');
  expect(reader.russianPack()?.version).toBe('1.10.0');
  const current = saved;
  assets.push({ ...assets[0], name: 'Onlystory-BA-ru-1.10.1.zip' });
  await expect(reader.installRussianPack()).rejects.toThrow(
    'manifest version mismatch',
  );
  expect(saved).toBe(current);
  expect(reader.russianPack()?.version).toBe('1.10.0');
  vi.resetModules();
  fetch.mockClear();
  const reopened = await import('./russian');
  await reopened.restoreRussianPack();
  expect(reopened.russianPack()?.version).toBe('1.10.0');
  expect(fetch).not.toHaveBeenCalled();
});
