import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

const id = 'ba-jp-990099';
const route = '/read/ba/' + id;
const media = '/private/ba-live/990099/media/bg_1.jpg';
test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(
    async ({ id, media, data }) => {
      const prefix = '/private/ba-live/990099/';
      const url = prefix + 'chapter.json',
        sceneUrl = prefix + 'scene.json';
      const group = 990099;
      const chapter = {
        version: 1,
        format: 'ba-text-v1',
        id,
        entryNodeId: group + ':0',
        nodes: ['text', 'end'].map((kind, i) => ({
          id: group + (i ? ':end' : ':0'),
          kind,
          speaker: '',
          text: { ja: 'テスト', en: 'Fixture', 'zh-CN': '测试' },
          scene: { background: 'platform', actors: [], window: 'narration' },
          ...(!i
            ? {
                source: {
                  row: 0,
                  index: 0,
                  contentId: group,
                  script: String(group),
                },
                next: group + ':end',
              }
            : {}),
        })),
      };
      const hash = Array.from(
        new Uint8Array(
          await crypto.subtle.digest('SHA-256', new Uint8Array([42])),
        ),
        (v) => v.toString(16).padStart(2, '0'),
      ).join('');
      const scene = {
        version: 1,
        id,
        localImport: false,
        assets: {
          files: [{ url: media, bytes: 1, sha256: hash }],
          backgrounds: { 1: { url: media, name: 'BG_Test' } },
          characters: {},
          music: {},
          sounds: {},
          voices: {},
          emotions: {},
          effects: {},
          transitions: {},
        },
        steps: chapter.nodes.map((node, i) => ({
          id: node.id,
          rows: i
            ? []
            : [{ row: 0, ScriptKr: '', TextJp: 'テスト', BGName: 1 }],
        })),
      };
      const cache = await caches.open('onlystory.media.v1');
      await cache.put(url, Response.json(chapter));
      await cache.put(sceneUrl, Response.json(scene));
      await cache.put(media, new Response(new Uint8Array([42])));
      data.preferences.autoSyncOnStartup = false;
      data.preferences.layout = 'text';
      data.installed[id] = true;
      data.installations = {
        [id]: { files: [url, sceneUrl, media], voices: ['ja', 'zh-CN'] },
      };
      const episode = {
        id,
        game: 'ba',
        story: 'Integrity',
        title: 'Preflight',
        category: 'Event',
        collectionId: 'ba-jp-event-9999',
        origin: 'game',
        availability: 'remote',
        order: 1,
        minutes: 1,
        description: '',
        date: '',
        nodes: [],
        assets: [url, sceneUrl],
        capabilities: [],
        acquisition: 'ba-live-v1',
        dynamicSource: { kind: 'ba-live' },
        content: { url, sceneUrl, format: chapter.format, count: 1 },
        entryNodeId: chapter.entryNodeId,
      };
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({ version: 1, episodes: [episode], recipes: {} }),
      );
    },
    { id, media, data: emptyData() },
  );
});

test('checks again on reopen and prevents reading after same-size corruption', async ({
  page,
}) => {
  await page.goto(route);
  await expect(page.locator('[data-ba-integrity=verified]')).toBeVisible();
  await expect(page.locator('.reader-page')).toBeVisible();
  await page.evaluate(
    async (url) =>
      (await caches.open('onlystory.media.v1')).put(
        url,
        new Response(new Uint8Array([43])),
      ),
    media,
  );
  await page.reload();
  await expect(page.locator('[data-ba-integrity=failed]')).toContainText(
    'bg_1.jpg',
  );
  await expect(page.locator('.reader-page')).toHaveCount(0);
  await page.getByRole('link', { name: 'Import & Read' }).click();
  await expect(page.getByText('Import local media files')).toBeVisible();
});

test('explains known limitations before playback and waits for consent', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const cache = await caches.open('onlystory.media.v1');
    const url = '/private/ba-live/990099/scene.json';
    const scene = await (await cache.match(url))!.json();
    scene.diagnostics = [
      { code: 'missing-video', detail: 'Opening movie unavailable' },
    ];
    await cache.put(url, Response.json(scene));
  });
  await page.goto(route);
  await expect(page.locator('[data-ba-integrity=warning]')).toContainText(
    'Opening movie unavailable',
  );
  await expect(page.locator('.reader-page')).toHaveCount(0);
  await page.locator('[data-ba-continue]').click();
  await expect(page.locator('.reader-page')).toBeVisible();
});
