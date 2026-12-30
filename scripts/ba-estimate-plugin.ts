import type { Plugin } from 'vite';

// The app and browser probes need only sizes and revisions. Keep the Node
// recipe reader and the source registry out of the browser.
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
