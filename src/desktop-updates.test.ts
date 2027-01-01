import { afterEach, expect, it, vi } from 'vitest';
import { compareVersions } from '../desktop/release-version.mjs';
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  checkDesktopUpdate,
  desktopUpdateSnapshot,
  releasesUrl,
  resetDesktopUpdatesForTests,
  runDesktopUpdateCheck,
  scheduleDesktopUpdateCheck,
  setDesktopUpdateChannel,
} from './desktop-updates';

const api = 'https://api.github.com/repos/kriss-spy/onlystory/releases';

afterEach(() => {
  resetDesktopUpdatesForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['0.3.9', 'v0.3.10', true],
  ['0.4.0', '0.3.99', false],
  ['0.3.1', 'v0.3.1', false],
  ['0.3.1-pre.1', 'v0.3.1', true],
  ['0.3.1+linux', 'v0.3.1', false],
  ['0.9.9', 'v1.0.0', true],
])(
  'compares installed %s against release %s',
  async (current, tag, available) => {
    const fetch = vi.fn(async () => Response.json({ tag_name: tag }));
    vi.stubGlobal('fetch', fetch);
    await expect(checkDesktopUpdate(current)).resolves.toEqual({
      tag,
      version: tag.replace(/^v/, ''),
      prerelease: false,
      available,
      assets: [],
      releaseUrl: releasesUrl + '/tag/' + tag,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      api + '/latest',
      expect.anything(),
    );
  },
);

it.each([
  { tag_name: 'v1.0.0', draft: true },
  { tag_name: 'v1.0.0', prerelease: true },
  { tag_name: 'v1.0.0-beta' },
  { tag_name: 'unversioned' },
  {},
])('rejects unexpected release data %j', async (data) => {
  vi.stubGlobal('fetch', async () => Response.json(data));
  await expect(checkDesktopUpdate()).rejects.toThrow();
});

it('does not report a rate limit as an up-to-date app', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }));
  await expect(checkDesktopUpdate()).rejects.toThrow();
});

it('selects the highest published preview and uses the exact repository tag', async () => {
  const fetch = vi.fn(async () =>
    Response.json([
      { tag_name: 'v0.3.2', prerelease: false },
      { tag_name: 'v0.4.0-pre.9', prerelease: true },
      {
        tag_name: 'v0.4.0-pre.10',
        prerelease: true,
        html_url: 'https://example.org/untrusted',
        assets: [
          {
            name: 'Onlystory-0.4.0-pre.10-linux-x64.tar.gz',
            state: 'uploaded',
          },
          { name: 'unfinished', state: 'starter' },
          null,
          { state: 'uploaded' },
        ],
      },
      { tag_name: 'v0.5.0', draft: true },
      { tag_name: 'v0.6.0', published_at: null },
      { tag_name: 'v1.0.0-pre.01' },
      { tag_name: 'v9.0.0/other' },
      null,
    ]),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(
    checkDesktopUpdate('0.4.0-pre.9', 'prerelease'),
  ).resolves.toEqual({
    tag: 'v0.4.0-pre.10',
    version: '0.4.0-pre.10',
    available: true,
    prerelease: true,
    assets: ['Onlystory-0.4.0-pre.10-linux-x64.tar.gz'],
    releaseUrl:
      'https://github.com/kriss-spy/onlystory/releases/tag/v0.4.0-pre.10',
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    api + '?per_page=100',
    expect.anything(),
  );
});

it('finds previews on later pages without trusting the Link URL', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([{ tag_name: 'v1.0.0' }], {
        headers: { link: '<https://example.org/page2>; rel="next"' },
      }),
    )
    .mockResolvedValueOnce(
      Response.json([{ tag_name: 'v1.1.0-rc.1+test', prerelease: true }]),
    );
  vi.stubGlobal('fetch', fetch);
  await expect(
    checkDesktopUpdate('1.0.0', 'prerelease'),
  ).resolves.toMatchObject({
    available: true,
    releaseUrl: releasesUrl + '/tag/v1.1.0-rc.1%2Btest',
  });
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    api + '?per_page=100&page=2',
    expect.anything(),
  );
});

it.each([
  ['0.4.0-pre.9', 'v0.4.0', true],
  ['0.4.0-pre.9', 'v0.4.0-pre.9', false],
  ['0.4.0-pre.9', 'v0.4.0-pre.8', false],
  ['0.4.0', 'v0.4.0-pre.10', false],
  ['0.3.1', 'v0.4.0-pre.1', true],
])(
  'checks %s against %s on the preview channel',
  async (current, tag, available) => {
    vi.stubGlobal('fetch', async () =>
      Response.json([{ tag_name: tag }, { tag_name: 'v0.3.1' }]),
    );
    await expect(
      checkDesktopUpdate(current, 'prerelease'),
    ).resolves.toMatchObject({ tag, available });
  },
);

it('graduates previews to a stable release with the same core version', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json([{ tag_name: 'v0.4.0-pre.11' }, { tag_name: 'v0.4.0' }]),
  );
  await expect(
    checkDesktopUpdate('0.4.0-pre.10', 'prerelease'),
  ).resolves.toMatchObject({
    tag: 'v0.4.0',
    available: true,
    prerelease: false,
  });
});

it.each([
  { list: [] },
  { list: [{ tag_name: 'v0.4.0', draft: true }] },
  { list: { tag_name: 'v0.4.0' } },
  { list: [{ tag_name: 'unversioned' }] },
])('treats an unusable preview list as an error: $list', async ({ list }) => {
  vi.stubGlobal('fetch', async () => Response.json(list));
  await expect(checkDesktopUpdate('0.3.1', 'prerelease')).rejects.toThrow();
});

it.each([
  '1.0',
  '01.0.0',
  '1.0.0-alpha..2',
  '1.0.0-pre.02',
  'v1.0.0-foo_bar',
  'v1.0.0/evil',
  'v1.0.0+',
])('rejects invalid semantic versions such as %s', (tag) => {
  expect(() => compareVersions(tag, '1.0.0')).toThrow();
});

it('orders SemVer identifiers numerically or lexically and ignores build metadata', () => {
  const order = [
    'alpha',
    'alpha.1',
    'alpha.beta',
    'beta',
    'beta.2',
    'beta.11',
    'beta.9007199254740992',
    'beta.9007199254740993',
    'rc.1',
  ];
  for (let index = 1; index < order.length; index++)
    expect(
      compareVersions('1.0.0-' + order[index - 1], '1.0.0-' + order[index]),
    ).toBeLessThan(0);
  expect(compareVersions('1.0.0-rc.1+build.1', 'v1.0.0-rc.1+build.2')).toBe(0);
});

it('throttles silent background checks, fails quietly offline, and re-checks after 4 hours', async () => {
  let clock = 1_000_000;
  const fetch = vi.fn(async () => Response.json({ tag_name: 'v99.0.0' }));
  vi.stubGlobal('fetch', fetch);

  // Offline silent check makes no request and leaves state idle.
  const offline = await runDesktopUpdateCheck('stable', {
    silent: true,
    isOnline: () => false,
    now: () => clock,
  });
  expect(offline).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(desktopUpdateSnapshot().status).toBe('idle');

  // Online silent check succeeds and updates shared state.
  const first = await runDesktopUpdateCheck('stable', {
    silent: true,
    current: '0.4.2',
    isOnline: () => true,
    now: () => clock,
  });
  expect(first?.available).toBe(true);
  expect(desktopUpdateSnapshot()).toMatchObject({
    channel: 'stable',
    status: 'checked',
    release: expect.objectContaining({ tag: 'v99.0.0', available: true }),
  });
  expect(fetch).toHaveBeenCalledTimes(1);

  // Within 4 hours, silent checks reuse cached result without hitting GitHub.
  clock += AUTO_UPDATE_CHECK_INTERVAL_MS - 1000;
  await runDesktopUpdateCheck('stable', {
    silent: true,
    current: '0.4.2',
    isOnline: () => true,
    now: () => clock,
  });
  expect(fetch).toHaveBeenCalledTimes(1);

  // After 4 hours, a silent error leaves the prior checked state intact (no error banner).
  clock += 2000;
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const failed = await runDesktopUpdateCheck('stable', {
    silent: true,
    current: '0.4.2',
    isOnline: () => true,
    now: () => clock,
  });
  expect(failed).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(desktopUpdateSnapshot().status).toBe('checked');
  expect(desktopUpdateSnapshot().release?.tag).toBe('v99.0.0');

  // Switching channel resets shared state cleanly.
  setDesktopUpdateChannel('prerelease');
  expect(desktopUpdateSnapshot()).toEqual({
    channel: 'prerelease',
    status: 'idle',
  });
});

it('schedules silent desktop update checks only when enabled and outside browser-test mode', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => Response.json({ tag_name: 'v99.0.0' }));
  vi.stubGlobal('fetch', fetch);

  // Disabled or browser-test mode skips unsolicited network requests.
  const stopDisabled = scheduleDesktopUpdateCheck({
    channel: 'stable',
    enabled: false,
    delayMs: 10,
    isDesktop: () => true,
    isBrowserTest: () => false,
  });
  const stopBrowserTest = scheduleDesktopUpdateCheck({
    channel: 'stable',
    enabled: true,
    delayMs: 10,
    isDesktop: () => true,
    isBrowserTest: () => true,
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(fetch).not.toHaveBeenCalled();
  stopDisabled();
  stopBrowserTest();

  // Enabled desktop mode runs deferred silent check.
  const stop = scheduleDesktopUpdateCheck({
    channel: 'stable',
    enabled: true,
    delayMs: 50,
    isDesktop: () => true,
    isBrowserTest: () => false,
    isOnline: () => true,
  });
  await vi.advanceTimersByTimeAsync(60);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(desktopUpdateSnapshot().release?.tag).toBe('v99.0.0');
  stop();
});

it('only offers Android upgrades with a published APK for this version', async () => {
  vi.stubGlobal('window', { onlystoryDesktop: { platform: 'android' } });
  const assets = [
    { state: 'uploaded', name: 'Onlystory-1.2.3-android-debug.apk' },
  ];
  vi.stubGlobal('fetch', async () =>
    Response.json({ tag_name: 'v1.2.3', assets }),
  );
  expect((await checkDesktopUpdate('1.0.0')).available).toBe(false);
  assets.push({ state: 'uploaded', name: 'Onlystory-1.2.3-android.apk' });
  expect((await checkDesktopUpdate('1.0.0')).available).toBe(true);
});
