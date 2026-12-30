import type { Plugin } from 'vite';

// Both the app and browser source probes must receive only the numeric
// identities, sizes and revisions, never the Node recipe reader or manifests.
export function baEstimatePlugin(): Plugin {
  return {
    name: 'onlystory-ba-estimate-index',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('/src/downloads/ba/estimate-index.ts')) return;
      const { baEstimateIndex } =
        await import('../src/downloads/ba/estimate-index.ts');
      return `export const baEstimateIndex = ${JSON.stringify(baEstimateIndex)};`;
    },
  };
}
