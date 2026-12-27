import type { BaCatalogEntry } from '../ba-live';
import { glRoot } from './catalog-metadata.mjs';

export const globalSnapshotRoot = glRoot;
export const globalManifestUrl = new URL('../resource-data.json', glRoot + '/')
  .href;
type GlobalCatalog = [BaCatalogEntry[], BaCatalogEntry[]];

// Nexon publishes one release manifest for both preload and on-demand
// resources. Its individual Unity bundles use the filename as the member.
export function parseGlobalCatalog(input: unknown): GlobalCatalog {
  const catalog = input as {
    market_game_id?: string;
    resources?: {
      resource_path?: string;
      resource_size?: number;
      resource_hash?: string;
    }[];
  };
  if (
    catalog?.market_game_id !== 'com.nexon.bluearchive' ||
    !Array.isArray(catalog.resources) ||
    !catalog.resources.some(
      (item) =>
        item?.resource_path === 'Preload/TableBundles/ExcelDB.db' &&
        item.resource_hash === '3f23ccd570961d35b6d99a4ea1b9f265' &&
        item.resource_size === 329715712,
    )
  )
    throw Error('Global resources do not match the bundled database.');
  const media: BaCatalogEntry[] = [],
    bundles: BaCatalogEntry[] = [];
  for (const item of catalog.resources) {
    const path = item?.resource_path;
    if (
      typeof path !== 'string' ||
      /[?#%\\\x00-\x1f]/.test(path) ||
      path.split('/').some((p) => !p || p === '.' || p === '..')
    )
      continue;
    const match = /^(?:Preload|GameData)\/(MediaResources|Android)\/(.+)$/.exec(
      path,
    );
    if (!match) continue;
    const bundle = match[1] === 'Android';
    const name = path.split('/').at(-1)!;
    if (bundle && !name.endsWith('.bundle')) continue;
    const bytes = item.resource_size,
      md5 = item.resource_hash;
    if (
      !bytes ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      !md5 ||
      !/^[a-f0-9]{32}$/i.test(md5)
    )
      continue;
    (bundle ? bundles : media).push({
      url: new URL(path, globalManifestUrl).href,
      name,
      path: (bundle ? 'Bundle/' : 'Media/') + match[2],
      bytes,
      crc: '',
      md5: md5.toLowerCase(),
      assetType: bundle ? 'bundle' : 'media',
      ...(bundle ? { memberPaths: [name] } : {}),
    });
  }
  if (!media.length || !bundles.length)
    throw Error('Incomplete Global resource catalog.');
  return [media, bundles];
}

export function loadGlobalCatalog(fetchManifest: () => Promise<unknown>) {
  // Each batch shares a single large manifest. A transient connection
  // failure on that first read should not fail every waiting chapter.
  return fetchManifest()
    .catch((error) => {
      if (
        error?.name === 'TimeoutError' ||
        /aborted due to timeout|Failed to fetch/i.test(error?.message ?? '')
      )
        return fetchManifest();
      throw error;
    })
    .then(parseGlobalCatalog);
}
