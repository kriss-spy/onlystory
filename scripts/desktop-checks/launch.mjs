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
  await app.evaluate(({ session }) => {
    globalThis.fetch = async () => {
      throw Error('Offline test blocked native fetch');
    };
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      ({ url }, done) =>
        done({ cancel: new URL(url).hostname !== '127.0.0.1' }),
    );
  });
}

export async function verifyRestart({
  executablePath,
  setup,
  online,
  beforeRestart,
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
    app = await _electron.launch({
      executablePath,
      env,
      args: [
        ...(executablePath ? [] : ['desktop']),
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
    const page = await app.firstWindow();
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
    const page = await start(false);
    const evidence = await online(page, app);
    await app.close();
    app = undefined;
    await beforeRestart?.(profile);
    const reopened = await start(true);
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
