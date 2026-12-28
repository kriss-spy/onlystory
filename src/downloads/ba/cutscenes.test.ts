import { expect, it } from 'vitest';
import { planBaChapterAssets } from '../ba-live';
import { addCutsceneRenders, timelineCaptions } from './cutscenes';
import { cutsceneFilename, cutsceneUrl } from '../../playback/ba/cutscene';

const path = 'ScCutScene/ScCutScene_13000_03';
const rows = [
  { ScriptKr: '#TIMELINENS;' + path },
  { ScriptKr: '#timelineNS;' + path },
  { ScriptKr: '#video;Scenario/Main/13000_SC_Video' },
];
const render = new File(['0000ftyplocal render'], 'ScCutScene_13000_03.mp4');
const signal = new AbortController().signal;
const plan = () =>
  planBaChapterAssets({
    group: 13290,
    characters: [],
    rows,
    bundleCatalog: [],
    mediaCatalog: [render.name, '13000_SC_Video.mp4', '13000_SC_Sound.ogg'].map(
      (name) => ({
        name,
        path: name,
        assetType: 'media',
        bytes: 10,
        crc: '1',
        url: 'https://example.invalid/' + name,
      }),
    ),
  });

it('binds a local render once and leaves the separate scenario movie soundtrack unresolved', async () => {
  const p = plan();
  expect(p.inputs.map((input) => input.filename)).toEqual([
    '13000_SC_Video.mp4',
  ]);
  const files = await addCutsceneRenders(
    p,
    'ba-jp-13290',
    rows,
    [render],
    false,
    signal,
  );
  expect(files).toEqual(new Map([[1, render]]));
  expect(p.outputs).toHaveLength(2);
  expect(p.inputs[1].sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(p.assets.cutscenes?.[path]).toEqual({
    supported: true,
    url: '/private/ba-live/13290/media/cutscenes/ScCutScene_13000_03.mp4',
  });
  expect(p.missing).toContainEqual({
    kind: 'movie-soundtrack',
    reference: 'Scenario/Main/13000_SC_Sound.ogg',
  });
  const second = plan();
  await addCutsceneRenders(
    second,
    'ba-gl-13290',
    rows,
    [
      new File(['ignored'], 'other.mp4'),
      new File(['0000ftypother render'], render.name),
    ],
    true,
    signal,
  );
  expect(second.inputs[1].sha256).not.toBe(p.inputs[1].sha256);
  expect(second.outputs[1].url).toBe(
    '/private/ba-gl/13290/media/cutscenes/ScCutScene_13000_03.mp4',
  );
});

it('rejects ambiguous and unrelated explicit recordings, and cannot escape the episode', async () => {
  const add = (...files: File[]) =>
    addCutsceneRenders(plan(), 'ba-jp-13290', rows, files, false, signal);
  await expect(add(render, render)).rejects.toThrow('only one');
  await expect(add(new File(['movie'], '13000_SC_Video.mp4'))).rejects.toThrow(
    'Unexpected',
  );
  await expect(add(new File(['not a movie'], render.name))).rejects.toThrow(
    'Invalid',
  );
  expect(cutsceneFilename('ScCutScene/../ScCutScene_13000_03')).toBeUndefined();
  expect(cutsceneUrl('ba-gl-../13290', path)).toBeUndefined();
});

it('keeps the original caption boundaries even when a localize row is absent', () => {
  const cues = timelineCaptions(
    (key) => (key.endsWith('002') ? '' : key),
    (key) => (key.endsWith('001') ? 'first' : undefined),
  );
  expect(cues[0]).toEqual({
    start: 7 / 30,
    end: 147 / 30,
    ja: 'ScCutScene_52000_01_01_Original_001',
    en: 'first',
  });
  expect(cues[1].start).toBe(253 / 30);
  expect(cues.at(-1)?.end).toBe(1418 / 30);
});
