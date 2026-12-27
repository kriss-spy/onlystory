import { _electron, expect } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const version = JSON.parse(
  readFileSync('desktop/package.json', 'utf8'),
).version;
export const releaseExe = path.resolve(
  process.env.ONLYSTORY_EXE ||
    (process.platform === 'win32'
      ? 'release/win-unpacked/Onlystory.exe'
      : 'release/linux-unpacked/onlystory-desktop'),
);

// Keep the loopback app server available, but prevent an offline pass from
// silently downloading missing media via Electron IPC or Chromium.
async function disconnect(app) {
  await app.evaluate(() => {
    globalThis.fetch = async () => {
      throw Error('Offline test blocked native fetch');
    };
  });
}

export async function verifyRestart({
  executablePath,
  setup,
  online,
  beforeRestart,
  prepareProfile,
  offline,
}) {
  // Store Linux Electron QA profiles on disk by default so parallel checks do
  // not exhaust RAM-backed /tmp tmpfs mounts.
  const profileBase = process.env.ONLYSTORY_QA_TMPDIR
    ? path.resolve(process.env.ONLYSTORY_QA_TMPDIR)
    : process.platform === 'linux'
      ? path.resolve('.cache', 'qa-profiles')
      : tmpdir();
  await mkdir(profileBase, { recursive: true });
  const profile = await mkdtemp(path.join(profileBase, 'onlystory-qa-'));
  let app;
  const errors = [];
  async function start(restart) {
    const env = { ...process.env };
    delete env.ONLYSTORY_DEV_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath,
      env,
      args: [
        ...(executablePath
          ? []
          : [process.env.ONLYSTORY_QA_DESKTOP || 'desktop']),
        // Block external requests before the first navigation. Installing
        // a webRequest handler during loadURL can cancel the local launch.
        ...(restart
          ? [
              '--proxy-server=http://127.0.0.1:1',
              '--proxy-bypass-list=127.0.0.1',
            ]
          : []),
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
        // Mesa under Xvfb is blocklisted by default. Exercise actual WebGL.
        ...(process.platform === 'linux'
          ? ['--ignore-gpu-blocklist', '--disable-dev-shm-usage']
          : []),
        '--onlystory-profile=' + profile,
      ],
      timeout: 60000,
    });
    if (restart) await disconnect(app);
    else if (setup) await setup(app);
    const runtime = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      version: app.getVersion(),
    }));
    expect(runtime).toEqual({ packaged: !!executablePath, version });
    const page = await app.firstWindow().catch(async (err) => {
      // A stalled service worker can also prevent graceful Electron exit.
      // Retry the offline launch once with the same files and registration.
      if (err.name !== 'TimeoutError') throw err;
      const child = app.process();
      if (child.exitCode === null && !child.signalCode) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGKILL');
        await exited;
      }
      app = undefined;
      throw err;
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('crash', () => errors.push('Renderer crashed'));
    page.setDefaultTimeout(60000);
    await page.waitForURL('**/games/*');
    await page.waitForFunction(
      () => !!window.onlystoryDesktop && !!navigator.serviceWorker.controller,
    );
    return page;
  }
  try {
    await prepareProfile?.(profile);
    const page = await start(false);
    const evidence = await online(page, app);
    await app.close();
    app = undefined;
    await beforeRestart?.(profile);
    if (!offline) return;
    const reopened = await start(true).catch((err) => {
      if (app || err.name !== 'TimeoutError') throw err;
      console.warn('Retrying stalled offline Electron launch');
      return start(true);
    });
    const result = await offline(reopened, evidence);
    expect(errors).toEqual([]);
    console.log('Offline restart passed', result);
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
