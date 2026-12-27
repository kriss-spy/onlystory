import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run after the library plugin copies the local playback runtimes. Never walk
// public/private: game libraries are downloaded explicitly by the reader.
export function pwaPlugin() {
  let output;
  return {
    name: 'onlystory-pwa',
    apply: 'build',
    configResolved(config) {
      output = resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      sequential: true,
      handler() {
        const files = [];
        function visit(directory, prefix = '') {
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const path = `${prefix}/${entry.name}`;
            if (entry.name === 'sw.js' || entry.name === 'private') continue;
            if (entry.isDirectory())
              visit(resolve(directory, entry.name), path);
            // Chapter recipes are verified and cached when selected. Installing
            // the shell must not request every chapter's download instructions.
            else if (!(
              /^(?:pjsk|ba)-/.test(entry.name) && entry.name.endsWith('.gz')
            ))
              files.push(path);
          }
        }
        visit(output);
        files.sort();
        const source = readFileSync(
          new URL('./service-worker.js', import.meta.url),
          'utf8',
        );
        const fingerprints = {};
        const licenses = {};
        // Keep the exact launch page in the worker so a host's injected
        // analytics script never has to become part of the offline app.
        const entryHtml = readFileSync(resolve(output, 'index.html'), 'utf8');
        const digest = (bytes) =>
          createHash('sha256').update(bytes).digest('base64');
        for (const file of files) {
          if (file === '/index.html') continue;
          const bytes = readFileSync(resolve(output, '.' + file));
          // SPA hosts often serve index.html for extensionless paths. Carry the
          // two small license notices verbatim in the worker for offline use.
          if (file.startsWith('/vendor/') && file.endsWith('/LICENSE')) {
            licenses[file] = bytes.toString('utf8');
            continue;
          }
          const hashes = [digest(bytes)];
          if (file === '/manifest.webmanifest') {
            // Accept only build-derived line endings and compact JSON.
            const lf = bytes.toString('utf8').replaceAll('\r\n', '\n');
            const compact = JSON.stringify(JSON.parse(lf));
            hashes.push(
              digest(lf),
              digest(lf.replaceAll('\n', '\r\n')),
              digest(compact),
              digest(compact + '\n'),
            );
          }
          fingerprints[file] = [...new Set(hashes)];
        }
        const manifest = JSON.stringify({ fingerprints, licenses, entryHtml });
        const version = createHash('sha256')
          .update(source)
          .update(manifest)
          .digest('hex')
          .slice(0, 20);
        writeFileSync(
          resolve(output, 'sw.js'),
          source
            .replace('__SHELL_VERSION__', JSON.stringify(version))
            .replace('__SHELL_FILES__', () => manifest),
        );
      },
    },
  };
}
