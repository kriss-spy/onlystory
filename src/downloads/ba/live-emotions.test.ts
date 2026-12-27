import { afterEach, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { planBaChapterAssets } from '../ba-live';
import { run } from './worker.mjs';
import { liveSoundPacks } from './live-sounds';
import { encodePng } from './png.mjs';

vi.mock('unity-asset-reader-texture', () => ({
  initTexture: async () => {},
  decodeImage: async () => ({
    width: 2,
    height: 1,
    rgba: Uint8Array.of(1, 2, 3, 255, 7, 8, 9, 255),
  }),
}));
vi.mock('unity-asset-reader', () => ({
  load: () => ({
    assets: (type: string) =>
      type === 'Texture2D'
        ? [{ name: 'Emoji' }]
        : [
            {
              name: 'Emoji',
              data: {
                fields: {
                  mSprites: [
                    { name: 'Emoji_Action', x: 1, y: 0, width: 1, height: 1 },
                  ],
                },
              },
            },
          ],
  }),
}));

const group = 10000010;
const member =
  'prologdepengroup-assets-_mx-uis-atlas-_mxprolog-2025-07-02_assets_all_cafe.bundle';
const zip = zipSync({ [member]: Uint8Array.of(1) });
const entry = {
  name: 'FullPatch_Prologue_016.zip',
  url: 'local://atlas.zip',
  assetType: 'bundle' as const,
  crc: '0',
  path: 'Bundle/atlas.zip',
  bytes: zip.length,
  memberPaths: [member],
};
const row = {
  GroupId: group,
  TextJp: 'test',
  SelectionGroup: 0,
  ScriptKr: '#1;em;[반응]\n#na;test',
};
const base = {
  group,
  rows: [row],
  mediaCatalog: [],
  bundleCatalog: [entry],
  characters: [],
};
afterEach(() => vi.unstubAllGlobals());

it('plans each original sprite once across compound emotions, cues and background effects', () => {
  const plan = planBaChapterAssets({
    ...base,
    region: 'gl',
    rows: [
      {
        ...row,
        BGEffect: 1679852157,
        ScriptKr: '#1;em;[전구]\n#2;EM;w\n#3;em;[땀]\n#4;em;[...]',
      },
    ],
  });
  expect(plan.inputs).toHaveLength(1);
  expect(plan.outputs.map((o) => o.sprite)).toEqual([
    'Emoji_Balloon_N',
    'Emoji_Bulb_1',
    'Emoji_Bulb_2',
    'Emoji_Sweat_1',
    'Emoji_Sweat_2',
    'Emoji_Heart',
  ]);
  for (const o of plan.outputs) {
    expect(o.member).toEqual(member);
    expect(o.url).toEqual(
      '/private/ba-gl/10000010/media/emotion/' + o.sprite + '.png',
    );
  }
});

it.each([true, false])(
  'uses the supplied atlas and warns when local files omit it (included = %s)',
  async (included) => {
    const files = new Map<string, Response>();
    vi.stubGlobal('caches', {
      open: async () => ({
        put: async (url: string, r: Response) => files.set(url, r),
        match: async (url: string) => files.get(url)?.clone(),
        delete: async (url: string) => files.delete(url),
      }),
    });
    const plan = planBaChapterAssets({
      ...base,
      bundleCatalog: included ? [entry] : [],
    });
    const result = await run({
      recipe: {
        ...plan,
        version: 2,
        group,
        tolerant: true,
        requireComplete: included,
        episode: {
          id: 'ba-jp-' + group,
          content: { url: '/chapter', sceneUrl: '/scene' },
        },
        inlineSource: {
          source: { GroupId: group, content: [row] },
          names: { DataList: [] },
        },
      },
      files: included ? [{ id: 0, filename: entry.name, buffer: zip }] : [],
    });
    const scene = await files.get('/scene')!.json();
    if (!included) {
      expect(plan.inputs).toEqual([]);
      expect(scene.assets.emotions).toEqual({});
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'missing-emotion-sprite' }),
      );
      return;
    }
    const url = scene.assets.emotions.Emoji_Action;
    expect(result.installationFiles).toContain(url);
    expect(scene.assets.files).toContainEqual(expect.objectContaining({ url }));
    expect(new Uint8Array(await files.get(url)!.arrayBuffer())).toEqual(
      await encodePng(Uint8Array.of(7, 8, 9, 255), 1, 1),
    );
  },
);

it('does not request the emoji atlas for procedural background layers', () => {
  const plan = planBaChapterAssets({
    ...base,
    rows: [{ BGEffect: 866423043 }, { BGEffect: 880081110 }],
  });
  expect(plan.inputs).toEqual([]);
});

it.each([80000022, 80000058])(
  'plans the Think bubble and its original sound in %i',
  (group) => {
    const name = 'SFX_Emoticon_Motion_Think';
    const bundleCatalog = [
      entry,
      {
        ...entry,
        url: 'local://audio.zip',
        memberPaths: [
          'prologdepengroup-assets-_mx-addressableasset-audio-_mxprolog-2025-07-02_assets_all_254036561.bundle',
        ],
      },
    ];
    const plan = planBaChapterAssets({
      ...base,
      group,
      rows: [{ ScriptKr: '#3;em;[딴생각]\n#3;greeting' }],
      bundleCatalog,
      soundPacks: liveSoundPacks(bundleCatalog),
    });
    expect(plan.assets.emotions.Emoji_Balloon_T).toBeTruthy();
    expect(plan.assets.sounds[name]).toBeTruthy();
    expect(plan.outputs).toContainEqual(
      expect.objectContaining({ kind: 'vorbis', name }),
    );
    expect(plan.missing).toEqual([]);
  },
);

it('includes both surprise sprites and resolves the short uppercase cue', () => {
  const plan = planBaChapterAssets({
    ...base,
    rows: [{ ScriptKr: '#1;EM;?!' }],
  });
  expect(Object.keys(plan.assets.emotions).sort()).toEqual([
    'Emoji_Exclamation',
    'Emoji_Question',
  ]);
  expect(plan.missing).toContainEqual({
    kind: 'sound',
    reference: 'SFX_Emoticon_Motion_Surprise',
  });
});
