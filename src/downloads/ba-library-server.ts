import { getActiveBaEndpoint, type BaRegion } from './ba-config';
import type { DesktopCatalogAssetSpec } from './providers';

export async function hasBaLibraryServer(): Promise<boolean> {
  if (typeof window === 'undefined' || window.onlystoryDesktop) return false;
  try {
    const response = await fetch('/api/ba/capabilities.json', {
      cache: 'no-store',
      mode: 'same-origin',
      signal: AbortSignal.timeout(5000),
    });
    return (
      response.ok &&
      !!response.headers.get('content-type')?.includes('application/json') &&
      (await response.json()).blueArchiveSync === true
    );
  } catch {
    return false;
  }
}

async function request(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await fetch(
    '/api/ba/' + path + '?' + new URLSearchParams(params),
    {
      headers: { 'X-Onlystory-Sync': '1' },
      cache: 'no-store',
      mode: 'same-origin',
      signal,
    },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(
      body?.error || `Blue Archive sync failed (HTTP ${response.status}).`,
    );
  }
  return response;
}

export function baLibraryTransport(signal: AbortSignal, region: BaRegion) {
  return {
    fetchImpl: async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const custom = getActiveBaEndpoint(region).source === 'custom';
      return request(
        'catalog',
        custom ? { url, custom: '1' } : { url },
        signal,
      );
    },
    readCatalogAsset: async (spec: DesktopCatalogAssetSpec) => {
      const response = await request(
        'database',
        { url: spec.url, bytes: String(spec.bytes), crc: String(spec.crc) },
        signal,
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== spec.bytes)
        throw Error('Incomplete Blue Archive database download.');
      return bytes;
    },
    readDatabaseKey: async (keyRegion: BaRegion) => {
      const response = await request('key', { region: keyRegion }, signal);
      const body = await response.json();
      if (typeof body?.key !== 'string' || !/^[a-f0-9]{64}$/i.test(body.key))
        throw Error('Invalid Blue Archive database key response.');
      return body.key.toLowerCase();
    },
  };
}
