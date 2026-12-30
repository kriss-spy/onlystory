import { expect, it } from 'vitest';
import { packBaCatalog, unpackBaCatalog } from './ba-catalog-assets';
import { episodes } from './fixtures';

it('preserves episode data and asset order across the bundled JSON round trip', () => {
  const shared = '/shared/audio,clip.wav?v=1';
  const other = '/local/背景.webp';
  const original = [
    { ...episodes[0], assets: [shared, other, shared] },
    { ...episodes[1], assets: [] },
    { ...episodes[2], assets: [other, shared] },
  ];
  const json = JSON.stringify(original);
  const packed = packBaCatalog(original);
  expect(packed.paths).toEqual([shared, other]);
  expect(packed.episodes.map((episode) => episode.assets)).toEqual([
    [0, 1, 0],
    [],
    [1, 0],
  ]);
  expect(JSON.stringify(original)).toBe(json);
  const restored = unpackBaCatalog(JSON.parse(JSON.stringify(packed)));
  expect(restored).toStrictEqual(JSON.parse(json));
});

it('accepts the unmodified JSON from direct imports and empty builds', () => {
  expect(unpackBaCatalog(episodes)).toBe(episodes);
  expect(unpackBaCatalog([])).toEqual([]);
  expect(unpackBaCatalog(packBaCatalog([]))).toEqual([]);
});
