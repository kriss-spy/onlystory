import { emptyData } from '../src/model';
test.use({ serviceWorkers: 'allow' });
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;

test('pairs an already converted catalog movie with user-selected Ogg audio', async ({
  page,
}) => {
  test.setTimeout(90000);
  const fixture = (...args: string[]) =>
    execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      ...args,
      'pipe:1',
    ]);
  const silent = fixture(
    'color=size=64x64:duration=0.5',
    '-c:v',
    'libx264',
    '-movflags',
    'frag_keyframe+empty_moov',
    '-f',
    'mp4',
  );
  const track = fixture(
    'anullsrc=r=44100:cl=mono:d=0.5',
    '-c:a',
    'libvorbis',
    '-f',
    'ogg',
  );
  const id = 'ba-jp-990099';
  await page.addInitScript(
    ({ visual, data, id }) => {
      const root = 'https://prod-clientpatch.bluearchiveyostar.com/test';
      const group = 990099;
      const prefix = '/private/ba-live/' + group;
      const url = prefix + '/chapter.json',
        sceneUrl = prefix + '/scene.json';
      data.preferences.autoSyncOnStartup = false;
      const episode = {
        id,
        game: 'ba',
        title: 'Sample',
        category: 'Event',
        story: 'Movie',
        collectionId: 'ba-test',
        order: 1,
        minutes: 1,
        availability: 'remote',
        origin: 'game',
        description: '',
        date: '',
        nodes: [],
        assets: [url, sceneUrl],
        capabilities: [],
        acquisition: 'ba-live-v1',
        entryNodeId: group + ':0',
        content: { url, sceneUrl, count: 1, format: 'ba-text-v1' },
        dynamicSource: { kind: 'ba-live' },
      };
      const recipe = {
        kind: 'ba-live',
        episodeId: id,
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
              ScriptKr: '#video;Scenario/Main/Test_Video',
              TextJp: '',
            },
          ],
        },
        cachedCharacters: { DataList: [] },
        cachedTables: {},
      };
      if (!localStorage.getItem('onlystory.v1')) {
        localStorage.setItem('onlystory.v1', JSON.stringify(data));
        localStorage.setItem(
          'onlystory.user-catalog.v1',
          JSON.stringify({
            version: 1,
            episodes: [episode],
            recipes: { [id]: recipe },
          }),
        );
      }
      Object.defineProperty(window, 'onlystoryDesktop', {
        value: {
          platform: 'linux',
          fetchAllowlisted: async () => ({
            bytes: new TextEncoder().encode(
              JSON.stringify({
                Table: {
                  video: {
                    path: 'Scenario/Main/Test_Video.mp4',
                    Bytes: 1,
                    Crc: 1,
                  },
                  sound: {
                    path: 'Scenario/Main/Test_Sound.ogg',
                    Bytes: 32,
                    Crc: 2,
                  },
                },
              }),
            ),
          }),
          prepareCatalogAsset: async ({ filename }: { filename: string }) => {
            if (filename !== 'Test_Video.mp4')
              throw Error('Unexpected network request: ' + filename);
            return {
              kind: 'bytes',
              verified: true,
              bytes: Uint8Array.of(42),
              sha256: 'fixture',
            };
          },
          convertBaVisual: async (value: Uint8Array) => {
            if (value.length !== 1 || value[0] !== 42)
              throw Error('Unexpected native input');
            return Uint8Array.from(visual);
          },
        },
      });
    },
    { visual: [...silent], data: emptyData(), id },
  );
  await page.goto('/downloads/' + id);
  await page
    .getByRole('button', { name: 'Download and import', exact: true })
    .click();
  const picker = page.getByLabel('Choose soundtracks and download');
  await expect(picker).toBeAttached({ timeout: 20000 });
  await picker.setInputFiles({
    name: 'Test_Sound.ogg',
    mimeType: 'audio/ogg',
    buffer: track,
  });
  await expect(page.getByText('Story integrity verified')).toBeVisible({
    timeout: 30000,
  });
  await page.reload();
  await expect(page.getByText('Story integrity verified')).toBeVisible();
  const bytes = await page.evaluate(async (id) => {
    const paths = JSON.parse(localStorage.getItem('onlystory.v1')!)
      .installations[id].files;
    const movie = paths.find((path: string) => path.endsWith('.mp4'));
    const response = await (
      await caches.open('onlystory.media.v1')
    ).match(movie);
    return [...new Uint8Array(await response!.arrayBuffer())];
  }, id);
  const output = Buffer.from(bytes);
  // Explicit maps fail if either stream is absent or cannot be decoded.
  expect(() =>
    execFileSync(
      ffmpeg,
      [
        '-loglevel',
        'error',
        '-xerror',
        '-i',
        'pipe:0',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-f',
        'null',
        '-',
      ],
      { input: output },
    ),
  ).not.toThrow();
});
