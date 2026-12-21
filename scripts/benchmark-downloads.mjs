// Offline comparison for #25. Run from the repository root after npm ci and
// npx playwright install chromium. No game files, server or git checkout needed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const baseline = 'e64f7a7^';
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 ** 2 });
const changed = new Set(
  git('diff', '--name-only', baseline, '--', 'src', 'scripts')
    .trim()
    .split('\n'),
);

function sources(before) {
  return {
    name: 'offline-benchmark',
    enforce: 'pre',
    load(id) {
      const path = relative('.', id.split('?')[0]).replaceAll('\\', '/');
      // Supply synthetic recipes in memory. Neither build downloads the catalog.
      if (path === 'src/downloads/ba-catalog.ts')
        return 'export async function loadBaRecipe(episode) { return episode.recipe }';
      if (path === 'src/downloads/pjsk-catalog.ts')
        return 'export const pjskDownloadById = new Map()';
      const historical = before && changed.has(path);
      if (!historical && path !== 'src/downloads/pjsk.ts') return;
      const source = historical
        ? git('show', baseline + ':' + path)
        : readFileSync(path, 'utf8');
      if (path !== 'src/downloads/pjsk.ts') return source;
      const loader =
        /(?:const recipes = import\.meta\.glob[\s\S]*?)?export async function loadPjskRecipe\([\s\S]*?\n\}/;
      if (!loader.test(source)) throw Error('PJSK recipe loader changed');
      return source.replace(
        loader,
        'export async function loadPjskRecipe(episode) { return episode.recipe }',
      );
    },
  };
}

async function bundle(before) {
  const { output } = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { 'import.meta.env.PROD': 'false' },
    plugins: [sources(before)],
    worker: { format: 'es', plugins: () => [sources(before)] },
    build: {
      write: false,
      rolldownOptions: {
        preserveEntrySignatures: 'strict',
        input: resolve('scripts/benchmark-downloads.browser.mjs'),
        output: { entryFileNames: 'test.js' },
      },
    },
  });
  const files = new Map(
    output.map((item) => [
      '/' + item.fileName,
      item.type === 'chunk' ? item.code : Buffer.from(item.source),
    ]),
  );
  for (const name of ['texture2ddecoder.js', 'texture2ddecoder.wasm'])
    files.set(
      '/vendor/texture2ddecoder/' + name,
      readFileSync('node_modules/texture2ddecoder-wasm/wasm/' + name),
    );
  return files;
}

async function measure(browser, files, game, count) {
  const page = await browser.newPage();
  try {
    await page.context().route('**/*', (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'https://benchmark.test') return route.abort();
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html>',
        });
      if (!files.has(pathname)) return route.abort();
      return route.fulfill({
        contentType: pathname.endsWith('.wasm')
          ? 'application/wasm'
          : 'text/javascript',
        body: files.get(pathname),
      });
    });
    await page.goto('https://benchmark.test/');
    return await page.evaluate(
      async ([game, count]) => {
        const { run } = await import('/test.js');
        return run(game, count);
      },
      [game, count],
    );
  } finally {
    await page.close();
  }
}

const versions = [await bundle(true), await bundle(false)];
const browser = await chromium.launch();
try {
  console.log(
    git('rev-parse', '--short', baseline).trim(),
    'vs working tree, Chromium',
    browser.version(),
  );
  for (const game of ['ba', 'pjsk'])
    for (const count of [1, 3]) {
      const samples = [[], []];
      for (let round = 0; round < 3; round++) {
        for (const index of round % 2 ? [1, 0] : [0, 1]) {
          const ms = await measure(browser, versions[index], game, count);
          samples[index].push(Math.round(ms));
        }
      }
      const [before, after] = samples.map(
        (values) => values.toSorted((a, b) => a - b)[1],
      );
      console.log({
        game,
        count,
        samples,
        before,
        after,
        speedup: (before / after).toFixed(2),
      });
    }
} finally {
  await browser.close();
}
