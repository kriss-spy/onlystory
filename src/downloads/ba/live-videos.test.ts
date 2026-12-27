import { expect, it } from 'vitest';
import { planBaChapterAssets } from '../ba-live';
import { decodeBaChapter } from '../../playback/ba/text';
import type { Episode } from '../../model';

function plan(
  id: string,
  names: string[],
  region: 'jp' | 'gl' = 'jp',
  local = false,
) {
  return planBaChapterAssets({
    group: 12345,
    region,
    characters: [],
    bundleCatalog: [],
    rows: [{ ScriptKr: '#Video;' + id }, { ScriptKr: '#videons2;' + id }],
    mediaCatalog: names.map((name) => ({
      name,
      path: name,
      assetType: 'media',
      bytes: 123,
      crc: '42',
      url: (local ? 'local://' : 'https://example.invalid/') + name,
    })),
  });
}
it('resolves repeated JP cues once and pairs local video and sound by input ID', () => {
  const p = plan(
    '11012',
    ['90002000_ED_Video_1.mp4', '90002000_ED_Sound_1.ogg'],
    'jp',
    true,
  );
  expect(p.outputs).toHaveLength(1);
  expect(p.inputs[p.outputs[0].input].role).toBe('video');
  expect(p.inputs[p.outputs[0].soundInput!].role).toBe('video-sound');
  expect(p.missing).toEqual([]);
  expect(p.assets.videos['11012']).toBe(
    '/private/ba-live/12345/media/videos/11012.mp4',
  );
});
it.each([
  ['10000', '10000_Title', '_en'],
  ['11059', '11058_SC', '_gl'],
  ['Scenario/Main/Test_01_Video', 'Test_01', ''],
  ['90000001', 'BlueNewWorld', '_en'],
])(
  'maps Global %s and reports separate soundtrack availability',
  (id, base, suffix) => {
    const visual = base + '_Video' + suffix + '.mp4';
    const p = plan(
      id,
      [base + '_Video.mp4', visual, base + '_Sound.ogg'],
      'gl',
    );
    expect(p.inputs.map((i) => i.filename)).toEqual([visual]);
    expect(p.outputs[0]).toMatchObject({
      kind: 'video',
      visualOnly: true,
      url: p.assets.videos[id],
    });
    expect(p.missing).toContainEqual({
      kind: 'movie-soundtrack',
      reference:
        'Scenario/' +
        (id.includes('Main') ? 'Main/' : 'Event/') +
        base +
        '_Sound.ogg',
    });
  },
);
it('leaves absent or unsafe movies unresolved', () => {
  for (const id of ['10000', 'Scenario/Main/../Test', 'toString'])
    expect(plan(id, ['Test.mp4']).assets.videos).toEqual({});
});
it('allows a live movie only within the chapter and region', () => {
  const episode = {
    id: 'ba-gl-12345',
    acquisition: 'ba-live-v1',
    content: { sceneUrl: 'scene.json' },
  } as Episode;
  const common = {
    speaker: '',
    text: { ja: '', en: '', 'zh-CN': '' },
    scene: { background: 'platform', actors: [] },
  };
  const decode = (video: string) =>
    decodeBaChapter(
      {
        version: 1,
        format: 'ba-text-v1',
        id: episode.id,
        entryNodeId: '12345:0',
        nodes: [
          {
            ...common,
            id: '12345:0',
            kind: 'video',
            source: { script: '12345', row: 0, contentId: 12345 },
            next: '12345:end',
            video,
          },
          { ...common, id: '12345:end', kind: 'end' },
        ],
      },
      episode,
    );
  const url = '/private/ba-gl/12345/media/videos/10000.mp4';
  expect(decode(url).nodes[0].video).toBe(url);
  for (const path of [
    url.replace('ba-gl', 'ba-live'),
    url.replace('12345', '12346'),
    url.replace('10000', '../10000'),
  ])
    expect(() => decode(path)).toThrow();
});
