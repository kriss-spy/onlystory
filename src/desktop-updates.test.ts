import { afterEach, expect, it, vi } from 'vitest';
import { checkDesktopUpdate } from './desktop-updates';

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
    vi.stubGlobal('fetch', async () => Response.json({ tag_name: tag }));
    await expect(checkDesktopUpdate(current)).resolves.toEqual({
      version: tag.replace(/^v/, ''),
      available,
    });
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
