import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { characterPacks } from './src/downloads/ba/character-packs.ts';
import { baEstimatePlugin } from './scripts/ba-estimate-plugin.ts';
import { baBundledCatalog } from './scripts/ba-bundled-catalog.ts';
import { libraryPlugin } from './scripts/library-plugin.mjs';
import { localPort } from './scripts/local-environment.mjs';
import { pwaPlugin } from './scripts/pwa-plugin.mjs';
import { Features } from 'lightningcss';
import { previewCompression } from './scripts/preview-compression.mjs';

// Tailscale Serve forwards this Host header to the loopback server. Keep the
// allowance in config so a fresh shell after reboot can read the host library.
const allowedHosts = ['wtb.tailf4ab12.ts.net'];

export default defineConfig(({ mode }) => ({
  // Older Android WebViews discard light-dark(), leaving dialogue transparent.
  // Explicit theme selectors in styles.css also tell Lightning CSS how to
  // override the system preference when lowering the function.
  css: {
    lightningcss:
      mode === 'android'
        ? { include: Features.LightDark }
        : { exclude: Features.LightDark },
  },
  server: {
    host: '127.0.0.1',
    allowedHosts,
    port: localPort,
    strictPort: true,
    watch: {
      ignored: [
        '**/.cache/**',
        '**/.audit/**',
        '**/test-results*/**',
        '**/playwright-report/**',
      ],
    },
  },
  optimizeDeps: { entries: ['index.html'] },
  preview: {
    host: '127.0.0.1',
    allowedHosts,
    port: localPort,
    strictPort: true,
  },
  build: {
    copyPublicDir: false,
    // aapt transparently expands .gz and strips its suffix, invalidating
    // recipe checksums. Keep the raw bytes under a neutral extension.
    ...(mode === 'android'
      ? {
          rolldownOptions: {
            output: {
              assetFileNames: (asset: { names: string[] }) =>
                asset.names[0]?.endsWith('.gz')
                  ? 'assets/[name]-[hash].bin'
                  : 'assets/[name]-[hash][extname]',
            },
          },
        }
      : {}),
    assetsInlineLimit: (file) =>
      file.endsWith('.json.gz') ? false : undefined,
  },
  plugins: [
    react(),
    baBundledCatalog({ pinnedOnly: mode === 'android' }),
    baEstimatePlugin(),
    {
      // Ship only the character index, not the multi-megabyte source manifests.
      name: 'onlystory-ba-character-packs',
      load(id) {
        if (id.endsWith('/src/downloads/ba/character-packs.ts'))
          return `export const characterPacks = ${JSON.stringify(characterPacks)};`;
      },
    },
    {
      name: 'onlystory-catalog-maps',
      apply: 'serve',
      enforce: 'pre',
      transform(code, id) {
        // Prevent Vite from inlining multi-megabyte fallback source maps for
        // generated data. Keep normal debugging for application modules.
        if (id.endsWith('.json')) return { code, map: { mappings: '' } };
      },
    },
    libraryPlugin(),
    mode !== 'android' && pwaPlugin(),
    {
      name: 'onlystory-preview-compression',
      configurePreviewServer(server) {
        server.middlewares.use(previewCompression(server.config.build.outDir));
      },
    },
  ],
}));
