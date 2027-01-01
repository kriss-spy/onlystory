import { openAsBlob, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js';

export const nativeAssets = {
  'sources.json': 'src/downloads/ba/sources.json',
  'native-transforms.json': 'src/downloads/ba/native-transforms.json',
  'cn-snapshot.json': 'desktop/cn-snapshot.json',
  'github-pins.tsv': 'scripts/android-github-pins.tsv',
};

// Android's asset packager can rename or expand compressed inputs. Verify the
// resulting APK against the actual Vite bundle, including the binary recipes.
export async function verifyAndroid(apk) {
  const zip = new ZipReader(new BlobReader(await openAsBlob(apk)), {
    useWebWorkers: false,
  });
  const dir = '.cache/android-dist';
  try {
    const entries = new Map(
      (await zip.getEntries()).map((entry) => [entry.filename, entry]),
    );
    const files = readdirSync(dir, {
      recursive: true,
      withFileTypes: true,
    }).filter((entry) => entry.isFile());
    async function verifyAsset(path, name) {
      const entry = entries.get('assets/' + name);
      if (
        !entry ||
        !readFileSync(path).equals(await entry.getData(new Uint8ArrayWriter()))
      )
        throw Error('APK asset mismatch: ' + path);
    }
    for (const file of files) {
      const path = join(file.parentPath, file.name);
      await verifyAsset(
        path,
        'public/' + relative(dir, path).split(sep).join('/'),
      );
    }
    for (const [name, path] of Object.entries(nativeAssets))
      await verifyAsset(path, name);
    console.log(
      `Verified ${files.length} web assets and ${Object.keys(nativeAssets).length} native Android assets.`,
    );
  } finally {
    await zip.close();
  }
}
