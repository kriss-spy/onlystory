import { afterEach, expect, it, vi } from 'vitest';
import { compareVersions } from '../desktop/release-version.mjs';
import { checkDesktopUpdate, releasesUrl } from './desktop-updates';

const api = 'https://api.github.com/repos/kriss-spy/onlystory/releases';

afterEach(() => vi.unstubAllGlobals());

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
