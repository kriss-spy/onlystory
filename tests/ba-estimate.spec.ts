import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import catalog from '../src/downloads/ba/catalog.json' with { type: 'json' };
import type { BaRecipe } from '../src/downloads/ba-catalog';

// Source probes use a separate Vite server with the app config disabled.
test('the browser probe estimates pinned BA stories without the source registry or recipe requests', async ({
  page,
}) => {
  const recipes = catalog
    .slice(0, 3)
    .map(
      ({ recipe }) =>
        JSON.parse(
          gunzipSync(
            readFileSync('src/downloads/ba/recipes/' + recipe),
          ).toString(),
        ) as BaRecipe,
    );
  const originals = new Map(
    recipes.flatMap((recipe) =>
      recipe.inputs.map(({ sha256, bytes }) => [sha256, bytes] as const),
    ),
  );
  const blocked: string[] = [];
  await page.route(/\/ba\/(?:sources\.json|recipes\/)/, (route) => {
    blocked.push(route.request().url());
    return route.abort();
  });
  await page.goto('/onlystory-local-library.json');
  const estimate = await page.evaluate(
    async (episodes) => {
      const { estimateDownloads } = await import('/src/downloads/estimate.ts');
      return estimateDownloads(episodes, new AbortController().signal);
    },
    recipes.map((recipe) => recipe.episode),
  );
  expect(blocked).toEqual([]);
  expect(estimate).toEqual({
    bytes: [...originals.values()].reduce((sum, size) => sum + size, 0),
    reusedBytes: 0,
    files: originals.size,
    unknownFiles: 0,
    originals: true,
  });
});
