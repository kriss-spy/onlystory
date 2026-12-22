import { expect, it } from 'vitest';
import sources from '../../downloads/ba/sources.json';
import prologue from '../../downloads/ba/recipe.json';
import { baRecording } from './soundtrack';
import type { BaAssets } from './types';

const assets = prologue.assets as BaAssets;

it('uses the recording identity even when the scenario cue and output filename differ', () => {
  expect(baRecording(assets, 10034)).toEqual({
    title: 'Aoharu',
    url: 'https://millennium-robotics-lab.github.io/blue-musphere/#ba-bgm-034-original',
  });
  const url = '/private/ba-gl/11000/media/bgm_10034.ogg';
  expect(
    baRecording(
      {
        ...assets,
        music: { 10034: { ...assets.music[10034], url } },
        files: [
          {
            url,
            bytes: 0,
            sha256:
              '21b1003fedaecf5beebd8332f8363b9e54301059065485388896e2914735d55c',
          },
        ],
      },
      10034,
    ),
  ).toEqual({
    title: '彩りキャンバス',
    url: 'https://millennium-robotics-lab.github.io/blue-musphere/#ba-bgm-180-original',
  });
});

it('never fabricates links for unlisted edits, ambience, missing assets or silence', () => {
  const edits = {
    ...assets,
    music: {
      9: { ...assets.music[9], url: '/music/Theme_09_Short.ogg' },
      20001: { ...assets.music[9], url: '/music/AMB_Rain.ogg' },
      999: assets.music[9],
    },
  };
  expect(baRecording(edits, 9)).toEqual({ title: 'Theme 09 Short', url: null });
  for (const cue of [0, 11, 999, 20001])
    expect(baRecording(edits, cue)).toBeNull();
});

it('keeps ambient sounds out of the OST even after live imports rename them', () => {
  const url = '/private/ba-live/11000/media/bgm_20001.ogg';
  const sha256 = sources.find(
    (source) => source.filename === 'AMB_Rain.ogg',
  )!.sha256;
  expect(
    baRecording(
      {
        ...assets,
        music: { 20001: { ...assets.music[9], url } },
        files: [{ url, bytes: 0, sha256 }],
      },
      20001,
    ),
  ).toBeNull();
});
