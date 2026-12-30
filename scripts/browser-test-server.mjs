import { createServer as createHttpServer } from 'node:http';
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { baEstimatePlugin } from './ba-estimate-plugin.ts';
import { libraryMiddleware } from './library-server.mjs';
import { compressedRecipeMiddleware } from './compressed-recipes.mjs';
import {
  libraryRoot,
  localPort,
  pjskLibraryRoot,
} from './local-environment.mjs';

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

// Reclaim snapshots left behind by SIGKILLed or timed-out test runs.
function pruneStaleSnapshots(cacheDir) {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('browser-build-'))
      continue;
    const dir = join(cacheDir, entry.name);
    try {
      const pidFile = join(dir, '.pid');
      let alive = false;
      try {
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        alive = isProcessAlive(pid);
      } catch {
        // Legacy snapshot without .pid: only prune if older than cutoff.
        alive = statSync(dir).mtimeMs > cutoff;
      }
      if (!alive) rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      // Ignore races with concurrent test runners.
    }
  }
}

// Hardlink immutable build outputs instead of copying hundreds of megabytes
// per Playwright run, falling back to copying across filesystems.
function linkOrCopyDir(source, destination) {
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      linkOrCopyDir(from, to);
    } else if (entry.isFile()) {
      try {
        linkSync(from, to);
      } catch {
        copyFileSync(from, to);
      }
    }
  }
}

// UI navigation exercises an immutable production build. Renderer/audio probes
// also import source modules directly, so retain Vite transforms for those URLs.
// A separate snapshot prevents another build from removing files mid-test.
const buildRoot = resolve(process.env.ONLYSTORY_BROWSER_DIST || 'dist');
if (
  !statSync(resolve(buildRoot, 'index.html'), {
    throwIfNoEntry: false,
  })?.isFile()
)
  throw new Error(
    `Missing browser build at ${buildRoot}. Build it with --mode browser-test first.`,
  );

const cacheRoot = resolve('.cache');
mkdirSync(cacheRoot, { recursive: true });
pruneStaleSnapshots(cacheRoot);
const frontendRoot = mkdtempSync(resolve('.cache/browser-build-'));
writeFileSync(join(frontendRoot, '.pid'), String(process.pid));
// Remove only this process's snapshot, including when startup fails.
process.once('exit', () => {
  if (dirname(frontendRoot) !== cacheRoot) return;
  try {
    rmSync(frontendRoot, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  } catch (error) {
    console.warn(`Could not remove browser snapshot ${frontendRoot}:`, error);
  }
});
linkOrCopyDir(buildRoot, frontendRoot);
const vite = await createViteServer({
  // Loading vite.config.ts would merge its watch object over watch:null and
  // start watching the private media library during a long verification run.
  configFile: false,
  plugins: [baEstimatePlugin()],
  // Verification must not replace the dependency files of a running dev server.
  cacheDir: 'node_modules/.vite-browser',
  appType: 'custom',
  optimizeDeps: {
    noDiscovery: true,
    include: ['pixi.js', 'pixi-live2d-display/cubism4'],
  },
  server: { middlewareMode: true, hmr: false, watch: null },
});
const library = libraryMiddleware(libraryRoot, frontendRoot, [pjskLibraryRoot]);
const compressedRecipes = compressedRecipeMiddleware();
const server = createHttpServer((req, res) => {
  compressedRecipes(req, res, () => {
    if (/^\/(?:src\/|node_modules\/|@)/.test(req.url ?? ''))
      vite.middlewares(req, res, () => {
        res.statusCode = 404;
        res.end('Test module not found');
      });
    else library(req, res);
  });
});
server.listen(localPort, '127.0.0.1', () => {
  console.log(`Browser verification: http://127.0.0.1:${localPort}`);
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    server.close();
    await vite.close();
    process.exit(0);
  });
