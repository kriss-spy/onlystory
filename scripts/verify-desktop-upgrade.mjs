import { _electron, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { releaseExe } from './desktop-checks/launch.mjs';

const [previous, current = releaseExe] = process.argv.slice(2);
if (!previous)
  throw Error(
    'Usage: node scripts/verify-desktop-upgrade.mjs <previous-executable> [current-executable]',
  );

const profile = await mkdtemp(path.join(tmpdir(), 'onlystory-upgrade-'));
const media = '/private/upgrade-check/line.ogg';
const marker = 'previous installation media';
const errors = [];
let origin, previousVersion, bookmark;

async function run(executable, phase) {
  const first = phase === 'previous';
  const env = { ...process.env };
  delete env.ONLYSTORY_DEV_URL;
  const app = await _electron.launch({
    executablePath: path.resolve(executable),
    env,
    args: [
      ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
      '--disable-gpu',
      '--onlystory-profile=' + profile,
    ],
    timeout: 60000,
  });
  try {
    const native = await app.evaluate(({ app, session }) => {
      // Leave the loopback server available without syncing live catalogs.
      globalThis.fetch = async () => {
        throw Error('Offline upgrade check');
      };
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*'] },
        ({ url }, done) =>
          done({ cancel: new URL(url).hostname !== '127.0.0.1' }),
      );
      return {
        version: app.getVersion(),
        packaged: app.isPackaged,
        profile: app.getPath('userData'),
      };
    });
    expect(native.packaged).toBe(true);
    expect(native.profile).toBe(profile);
    if (first) previousVersion = native.version;
    else
      expect(native.version, 'Use two different release versions').not.toBe(
        previousVersion,
      );
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('crash', () => errors.push('Renderer crashed'));
    page.setDefaultTimeout(60000);
    await page.waitForURL('**/games/*');
    const start = new URL(page.url());
    if (first) origin = start.origin;
    else {
      expect(start.origin).toBe(origin);
      expect(start.pathname).toBe('/games/ba');
    }
    // Check the first document before a reload or a waiting worker can hide a stale shell.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Library', exact: true }).click();
    const panel = page.getByRole('region', { name: 'App installation' });
    await expect(panel, phase + ' renderer version').toContainText(
      'Onlystory ' + native.version,
    );
    const startup = page.getByLabel('Startup game');
    if (first) await startup.selectOption('ba');
    await expect(startup).toHaveValue('ba');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    if (first) {
      await page.evaluate(
        async ({ media, marker }) => {
          const cache = await caches.open('onlystory.media.v1');
          await cache.put(
            media,
            new Response(marker, { headers: { 'Content-Type': 'audio/ogg' } }),
          );
        },
        { media, marker },
      );
      // The bundled example exercises a real saved branch without private story data.
      await page.goto(origin + '/read/ba/ba-1?line=decision');
      await page.getByRole('button', { name: 'Follow the signal' }).click();
      await expect(page).toHaveURL(/line=follow/);
      await page.getByRole('button', { name: 'Bookmark passage' }).click();
      await expect(
        page.getByRole('button', { name: 'Remove bookmark' }),
      ).toBeVisible();
      bookmark = page.url();
    } else {
      expect(
        await page.evaluate(async (url) => (await fetch(url)).text(), media),
      ).toBe(marker);
      await page.getByRole('link', { name: 'Bookmarks', exact: true }).click();
      await page.locator('.bookmark-item a').click();
      await expect(page).toHaveURL(bookmark);
      await expect(
        page.getByRole('button', { name: 'Remove bookmark' }),
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
    console.log(phase, native.version, 'passed');
  } finally {
    await app.close();
  }
}

try {
  await run(previous, 'previous');
  await run(current, 'upgrade');
  await run(current, 'restart');
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
