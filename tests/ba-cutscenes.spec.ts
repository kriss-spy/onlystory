import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test, expect } from '@playwright/test';
import { emptyData } from '../src/model';

test.use({
  serviceWorkers: 'allow',
  // The scene initializes Spine before showing the recording or subtitles.
  // Headless Chromium on GPU-less CI hosts needs a software WebGL context.
  ...(process.env.CI &&
    process.platform === 'linux' &&
    process.getuid?.() === 0 && {
      launchOptions: {
        args: [
          '--use-angle=swiftshader',
          '--enable-webgl',
          '--enable-unsafe-swiftshader',
          '--ignore-gpu-blocklist',
          '--disable-gpu-sandbox',
        ],
      },
    }),
});

test('imports a local timeline recording, plays offline and retains the next missing barrier', async ({
  page,
}) => {
  test.setTimeout(90000);
  const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
  const clip = execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=size=64x64:duration=1',
    '-c:v',
    'libx264',
    '-movflags',
    'frag_keyframe+empty_moov',
    '-f',
    'mp4',
    'pipe:1',
  ]);
  const id = 'ba-gl-990098';
  await page.addInitScript(
    ({ data, id }) => {
      Object.defineProperty(window, 'onlystoryDesktop', {
        value: {
          platform: 'linux',
          prepareCatalogAsset: async () => {
            throw Error('Unexpected remote asset');
          },
        },
      });
      if (localStorage.getItem('onlystory.v1')) return;
      data.preferences.autoSyncOnStartup = false;
      data.preferences.reducedMotion = true;
      const group = 990098;
      const prefix = '/private/ba-gl/' + group;
      const url = prefix + '/chapter.json',
        sceneUrl = prefix + '/scene.json';
      const episode = {
        id,
        game: 'ba',
        story: 'Timeline',
        title: 'Timeline test',
        category: 'Event',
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
        content: { url, sceneUrl, count: 2, format: 'ba-text-v1' },
        dynamicSource: { kind: 'ba-live' },
      };
      const recipe = {
        kind: 'ba-live',
        episodeId: id,
        group,
        region: 'gl',
        contentUrl: url,
        sceneUrl,
        cachedSource: {
          GroupId: group,
          content: ['01', '03'].map((n) => ({
            GroupId: group,
            SelectionGroup: 0,
            ScriptKr: '#timelineNS;ScCutScene/ScCutScene_52000_' + n,
            TextJp: '',
          })),
        },
        cachedCharacters: { DataList: [] },
        cachedTables: {
          cutsceneCaptions: [{ start: 0.2, end: 0.8, ja: '字幕' }],
        },
      };
      localStorage.setItem('onlystory.v1', JSON.stringify(data));
      localStorage.setItem(
        'onlystory.user-catalog.v1',
        JSON.stringify({
          version: 1,
          episodes: [episode],
          recipes: { [id]: recipe },
        }),
      );
    },
    { data: emptyData(), id },
  );
  await page.goto('/downloads/' + id);
  await page
    .getByRole('button', { name: 'Download and import', exact: true })
    .click();
  await expect(page.getByText('Available offline on this device')).toBeVisible({
    timeout: 30000,
  });
  await page.getByRole('link', { name: 'Read story', exact: true }).click();
  await page.getByRole('button', { name: 'Continue anyway' }).click();
  await page.getByText('Cutscene subtitles', { exact: true }).click();
  await expect(page.getByText('字幕', { exact: true })).toBeVisible();
  await page.goto('/downloads/' + id);
  await page.getByLabel('Choose files and download').setInputFiles({
    name: 'ScCutScene_52000_01.mp4',
    mimeType: 'video/mp4',
    buffer: clip,
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            !!(await (
              await caches.open('onlystory.media.v1')
            ).match(
              '/private/ba-gl/990098/media/cutscenes/ScCutScene_52000_01.mp4',
            )),
        ),
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(page.getByLabel('Choose files and download')).toBeEnabled();
  await page.reload();
  await page.getByRole('link', { name: 'Read story', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Continue anyway' }),
  ).toBeVisible({ timeout: 15000 });
  await page.route('**/private/**', (route) => route.abort());
  await page.getByRole('button', { name: 'Continue anyway' }).click();
  const video = page.locator('.ba-cutscene-video');
  await expect(video).toHaveJSProperty('videoWidth', 64);
  await expect(video).toHaveJSProperty('paused', true);
  await expect(video).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(() =>
      video.evaluate((el: HTMLVideoElement) => {
        const cue = el.textTracks[0]?.cues?.[0] as VTTCue;
        return cue && [cue.startTime, cue.endTime, cue.text];
      }),
    )
    .toEqual([0.2, 0.8, '字幕']);
  await video.evaluate((el: HTMLVideoElement) => el.play());
  const button = page.getByRole('button', {
    name: 'Continue story',
    exact: true,
  });
  await expect(button).toBeVisible();
  await expect(
    page.getByText('ScCutScene_52000_03.mp4', { exact: true }),
  ).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(button).toBeVisible();
  await button.click();
  await expect(button).toBeHidden();
});
