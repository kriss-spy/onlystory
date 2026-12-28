import { it, expect } from 'vitest';
import { planBaChapterAssets } from '../ba-live';
import sources from './sources.json';
const popup = sources.find((item) => item.filename === 'popup22.PNG')!;
const media = {
  name: popup.filename,
  url: popup.url,
  path: popup.path!,
  crc: popup.crc!,
  bytes: popup.bytes,
  assetType: 'media' as const,
};
const base = {
  group: 10000005,
  characters: [],
  mediaCatalog: [media],
  bundleCatalog: [],
};

it('resolves the live prologue popup across rows and preserves the original filename case', () => {
  const plan = planBaChapterAssets({
    ...base,
    rows: [47, 48, 49, 50].map((row) => ({
      row,
      ScriptKr: '',
      PopupFileName: 'popup22',
    })),
  });
  expect(plan.inputs).toHaveLength(1);
  expect(plan.inputs[0]).toMatchObject({
    role: 'popup',
    filename: 'popup22.PNG',
    url: popup.url,
  });
  expect(plan.outputs).toEqual([
    {
      kind: 'copy',
      url: plan.assets.popups.popup22,
      input: 0,
      mime: 'image/png',
    },
  ]);
  expect(plan.assets.popups.popup22).toMatch(/\/popups\/popup22.png$/);
});

it('retains missing popup diagnostics and never injects external references into local imports', () => {
  const plan = planBaChapterAssets({
    ...base,
    mediaCatalog: [{ ...media, url: 'local://popup22.PNG' }],
    rows: [{ ScriptKr: '', PopupFileName: 'popup99', BGEffect: 3134544579 }],
  });
  expect(plan.inputs).toEqual([]);
  expect(plan.assets.popups).toEqual({});
  expect(plan.assets.effects).toEqual({});
});

it('binds UnderFire to verified reference originals exactly once', () => {
  const plan = planBaChapterAssets({
    ...base,
    rows: [1, 2].map(() => ({ ScriptKr: '', BGEffect: 3134544579 })),
  });
  expect(plan.inputs).toHaveLength(5);
  for (const output of plan.outputs) {
    const source = sources[plan.inputs[output.input].pinnedId!];
    expect(source.alias).toBeDefined();
    expect(plan.assets.effects[source.alias!]).toBe(output.url);
    expect(plan.inputs[output.input].url).toBe(source.url);
  }
});

it('uses current texture members for shot, nkultra and nkultrabreak', () => {
  const memberPaths = ['_mxprolog', '_mxdependency-textures'].map(
    (f) =>
      'assets-_mx-effectsfreezed-texture-' +
      f +
      '-2025-07-02_assets_all_123.bundle',
  );
  const plan = planBaChapterAssets({
    ...base,
    bundleCatalog: [
      {
        ...media,
        url: 'local://effects.zip',
        name: 'effects.zip',
        assetType: 'bundle',
        memberPaths,
      },
    ],
    rows: [{ ScriptKr: '#fx;Shot_Center\n#1;fx;nkultra\n#2;fx;nkultrabreak' }],
  });
  expect(plan.inputs).toHaveLength(1);
  expect(plan.outputs).toHaveLength(6);
  for (const output of plan.outputs) {
    expect(output.member).toBe(
      memberPaths[output.name === 'FX_TEX_Noise_15' ? 1 : 0],
    );
    expect(output.url).toBe(plan.assets.effects[output.name!]);
  }
});

it('matches Global emotion, effect and sound bundles using the Global filenames', async () => {
  const { liveSoundPacks } = await import('./live-sounds');
  const bundleCatalog = [
    'prologdepengroup-assets-_mx-uis-atlas-_mxprolog-2024-11-18_assets_all_1611534265.bundle',
    'prologdepengroup-assets-_mx-addressableasset-audio-_mxprolog-2024-11-18_assets_all_3781001209.bundle',
    'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2024-11-18_assets_all_3056756961.bundle',
  ].map((name) => ({
    name,
    url: 'https://ba.dn.nexoncdn.co.kr/' + name,
    path: name,
    crc: '',
    md5: 'a'.repeat(32),
    bytes: 123,
    assetType: 'bundle' as const,
    memberPaths: [name],
  }));
  const plan = planBaChapterAssets({
    ...base,
    region: 'gl',
    bundleCatalog,
    soundPacks: liveSoundPacks(bundleCatalog),
    rows: [
      {
        ScriptKr: '#1;em;[!]\n#fx;Shot_Center;0;0',
        Sound: 'SFX_Emoticon_Motion_Respond',
      },
    ],
  });
  expect(plan.assets.sounds.SFX_Emoticon_Motion_Respond).toBeTruthy();
  expect(plan.assets.emotions.Emoji_Exclamation).toBeTruthy();
  expect(plan.assets.effects.FX_TEX_Hit_01).toBeTruthy();
});

it('extracts smoke and tracer textures from the matching regional bundle only once', () => {
  const jp =
    'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2025-07-02_assets_all_1825571283.bundle';
  const gl =
    'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2021-10-29_001_assets_all_1805945141.bundle';
  const other =
    'prologdepengroup-assets-_mx-effectsfreezed-texture-_mxprolog-2024-11-18_assets_all_3056756961.bundle';
  for (const region of ['jp', 'gl'] as const) {
    const bundleCatalog = (region === 'gl' ? [other, gl] : [jp]).map(
      (name) => ({
        ...media,
        name,
        assetType: 'bundle' as const,
        url: 'local://' + name,
        ...(region === 'gl' ? { md5: 'a'.repeat(32) } : {}),
        memberPaths: [name],
      }),
    );
    const plan = planBaChapterAssets({
      ...base,
      region,
      bundleCatalog,
      rows: [1851682098, 1851682098, 2461497518, 1621451241, 2298143578].map(
        (BGEffect) => ({ ScriptKr: '', BGEffect }),
      ),
    });
    expect(plan.inputs).toHaveLength(1);
    expect(plan.outputs.map((o) => o.name)).toEqual([
      'FX_TEX_Smoke_RGB_15',
      'FX_TEX_Bulletline_02',
    ]);
    for (const output of plan.outputs)
      expect(output.member).toBe(region === 'jp' ? jp : gl);
  }
});
