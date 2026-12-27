import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';
test.use({ serviceWorkers: 'allow' });

test('desktop repairs a partial live chapter once online and respects removed stories', async ({
  page,
}) => {
  const data = emptyData();
  data.preferences.autoSyncOnStartup = false;
  const id = 'ba-jp-990097';
  data.readStatus[id] = { read: true, updatedAt: 1000 };
  await page.addInitScript(
    ({ data, id }) => {
      const root = 'https://prod-clientpatch.bluearchiveyostar.com/test';
      const episodes = [],
        recipes: Record<string, unknown> = {};
      data.installations = {};
      for (const group of [990097, 990098]) {
        const episodeId = 'ba-jp-' + group;
        const prefix = '/private/ba-live/' + group;
        const url = prefix + '/chapter.json',
          sceneUrl = prefix + '/scene.json';
        const files = [url, sceneUrl];
        episodes.push({
          id: episodeId,
          game: 'ba',
          title: 'Repair test',
          category: 'Event',
          story: 'Repair',
          collectionId: 'ba-jp-event-9999',
          order: 1,
          minutes: 1,
          availability: 'remote',
          origin: 'game',
          description: '',
          date: '',
          nodes: [],
          assets: files,
          capabilities: [],
          acquisition: 'ba-live-v1',
          entryNodeId: group + ':0',
          content: { url, sceneUrl, count: 1, format: 'ba-text-v1' },
          dynamicSource: { kind: 'ba-live' },
        });
        recipes[episodeId] = {
          kind: 'ba-live',
          episodeId,
          group,
          region: 'jp',
          contentUrl: url,
          sceneUrl,
          resourceBaseUrl: root,
          mediaCatalogUrl: root + '/media.json',
          cachedSource: {
            GroupId: group,
            content: [
              {
                GroupId: group,
                SelectionGroup: 0,
                ScriptKr: '',
                TextJp: 'こんにちは',
                BGName: 1,
              },
            ],
          },
          cachedCharacters: { DataList: [] },
          cachedTables: { backgrounds: [{ Name: 1, BGFileName: 'BG_Test' }] },
        };
        data.installed[episodeId] = episodeId === id;
        data.installations[episodeId] = { files, voices: ['ja', 'zh-CN'] };
      }
      if (!localStorage.getItem('onlystory.v1')) {
        localStorage.setItem('onlystory.v1', JSON.stringify(data));
        localStorage.setItem(
          'onlystory.user-catalog.v1',
          JSON.stringify({ version: 1, episodes, recipes }),
        );
      }
      Object.defineProperty(window, 'onlystoryDesktop', {
        value: {
          platform: 'linux',
          fetchAllowlisted: async () => ({
            bytes: new TextEncoder().encode(
              JSON.stringify({
                Table: {
                  bg: { path: 'Prologue/BG_Test.jpg', Bytes: 1, Crc: 1 },
                },
              }),
            ),
          }),
          prepareCatalogAsset: async () => {
            const count = Number(localStorage.getItem('requests') ?? 0);
            localStorage.setItem('requests', String(count + 1));
            return {
              kind: 'bytes',
              verified: true,
              bytes: Uint8Array.of(42),
              sha256: 'fixture',
            };
          },
        },
      });
    },
    { data, id },
  );
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    }),
  );
  await page.goto('/games/ba');
  const state = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('onlystory.v1')!));
  await expect
    .poll(async () => (await state()).installations[id].repairPending)
    .toBe(true);
  expect((await state()).installed[id]).toBe(false);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: true });
    window.dispatchEvent(new Event('online'));
  });
  await expect
    .poll(async () => (await state()).installed[id], { timeout: 15000 })
    .toBe(true);
  const after = await state();
  expect(after.installations[id].repairPending).toBeUndefined();
  expect(after.readStatus[id]).toEqual(data.readStatus[id]);
  expect(after.installed['ba-jp-990098']).toBe(false);
  expect(after.installations[id].files).toContain(
    '/private/ba-live/990097/media/bg_1.jpg',
  );
  expect(await page.evaluate(() => localStorage.getItem('requests'))).toBe('1');
});
