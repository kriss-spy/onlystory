import { expect, it } from 'vitest';
import { spineAssetNames, backgroundAnimation } from './live-spine';
import { planBaChapterAssets } from '../ba-live';
import { planCharacters } from './live-characters';
it('limits the lobby alias to the affected lobby', () => {
  expect(spineAssetNames('CH9996_home')).toEqual([
    'ch9996_home',
    'ch0996_home',
  ]);
  for (const actor of ['NP0051_spr', 'NP0052_spr', 'NP0092_spr'])
    expect(spineAssetNames(actor)).toEqual([actor.toLowerCase()]);
});
it('uses Global Izumi numbered assets instead of mislabeled Maki updates', () => {
  const entry = (suffix: string, md5: string) => {
    const name =
      'assets-_mx-spinecharacters-np0051_spr-_mxdependency-' +
      suffix +
      '.bundle';
    return {
      name,
      md5,
      path: name,
      memberPaths: [name],
      url: name,
      bytes: 1,
      crc: '',
      assetType: 'bundle' as const,
    };
  };
  const catalog = [
    entry('2024-11-18_002', 'original'),
    entry('2024-11-18_003', 'pages'),
    entry('textassets-2026-07-02', 'a7f51fb15c6ba2e271e5730e54ba1132'),
    entry('textures-2026-07-02', 'e88221bbcc2da4f85494c43f83aa355e'),
  ];
  const selected = () =>
    planCharacters(
      new Set(['izumi']),
      [{ NameKR: 'izumi', SpinePrefabName: 'CharacterSpine_NP0051' }],
      catalog,
      '',
      (e) => catalog.findIndex((item) => item === e),
      [],
    ).models[0].parts.map((part) => part.input);
  expect(selected()).toEqual([0, 1]);
  catalog[2].md5 = 'corrected';
  catalog[3].md5 = 'corrected-pages';
  expect(selected()).toEqual([2, 3]);
});
it('resolves idle cues only against verified skeleton animations', () => {
  expect(backgroundAnimation('CH0264_home', 'Idle_01', ['Idle'])).toBe('Idle');
  for (const model of ['SC200004_01', 'SC200004_02']) {
    expect(
      backgroundAnimation(model, 'Idle_01', ['Idle_BG01', 'Idle_BG02']),
    ).toBe('Idle_BG01');
    expect(
      backgroundAnimation(model, 'Idle_01', ['Idle_BG01', 'Idle_01']),
    ).toBe('Idle_01');
    expect(() =>
      backgroundAnimation(model, 'Talk_01_M', ['Idle_BG01']),
    ).toThrow();
  }
  expect(() => backgroundAnimation('Other', 'Idle_01', ['Idle'])).toThrow();
});
const base = { characters: [], mediaCatalog: [], bundleCatalog: [] };
it.each(['jp', 'gl'] as const)(
  'limits absent background handling to verified %s rows',
  (region) => {
    for (const [group, index, BGName] of [
      [1004305, 158, 3398713047],
      [2004403, 54, 1007327460],
    ]) {
      const rows = Array.from({ length: index + 1 }, (_, i) => ({
        BGName: i === index ? BGName : 0,
      }));
      const plan = planBaChapterAssets({ ...base, group, region, rows });
      expect(plan.missing).toEqual([]);
      expect(plan.assets.sourceGaps).toMatchObject([
        { group, row: index, field: 'BGName', value: BGName },
      ]);
      expect(
        planBaChapterAssets({ ...base, group, region, rows: rows.slice(1) })
          .missing,
      ).toHaveLength(1);
    }
  },
);
it('reports the absent Global Theme_01 and prefers an available original', () => {
  const options = {
    ...base,
    group: 32200,
    region: 'gl' as const,
    rows: [{ BGMId: 1 }],
    tables: { bgm: [{ Id: 1, Path: 'Audio/BGM/Theme_01' }] },
  };
  expect(planBaChapterAssets(options).assets.sourceGaps).toMatchObject([
    { field: 'BGMId', value: 1 },
  ]);
  expect(
    planBaChapterAssets({ ...options, region: 'jp' }).missing,
  ).toHaveLength(1);
  const plan = planBaChapterAssets({
    ...options,
    mediaCatalog: [
      {
        path: 'Audio/BGM/Theme_01.ogg',
        name: 'Theme_01.ogg',
        url: 'local://Theme_01.ogg',
        crc: '0',
        bytes: 10,
        assetType: 'media',
      },
    ],
  });
  expect(plan.assets.sourceGaps).toBeUndefined();
  expect(plan.inputs[0].role).toBe('bgm');
});
