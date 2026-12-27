import { it, expect } from 'vitest';
import { planBaChapterAssets } from '../ba-live';
const member = (role: string) =>
  'assets-_mx-spinelobbies-aru_home-_mxdependency-' +
  role +
  '-2025-07-02_assets_all_5678.bundle';
const pack = {
  name: 'FullPatch_568.zip',
  url: 'https://example.org/FullPatch_568.zip',
  path: 'Bundle/FullPatch_568.zip',
  bytes: 12345,
  crc: '2',
  assetType: 'bundle' as const,
  memberPaths: [member('textures'), member('textassets'), member('materials')],
};
const base = {
  group: 1000002,
  characters: [],
  mediaCatalog: [],
  bundleCatalog: [pack],
  rows: [{ BGName: 1 }, { BGName: 2 }],
  tables: {
    backgrounds: [1, 2].map((Name) => ({
      Name,
      BGType: 'Spine',
      BGFileName: 'UIs/03_Scenario/01_Background/SpineBG_LobbyAru',
      AnimationName: Name === 1 ? 'Idle_01' : 'Talk_01_M',
    })),
  },
};
it('resolves LobbyAru as the Aru_home skeleton and keeps both cues in one verified pack', () => {
  const plan = planBaChapterAssets(base);
  expect(plan.missing).toEqual([]);
  expect(plan.inputs).toHaveLength(1);
  expect(plan.models).toEqual([
    {
      model: 'Aru_home',
      actors: [],
      backgrounds: [1, 2],
      parts: [
        { input: 0, member: member('textures') },
        { input: 0, member: member('textassets') },
      ],
    },
  ]);
  expect(plan.assets.backgrounds[2]).toMatchObject({
    renderer: 'spine',
    animation: 'Talk_01_M',
  });
  expect(
    planBaChapterAssets({ ...base, bundleCatalog: [] }).missing,
  ).toHaveLength(2);
});
it('plans an authored fileless blur cue but still blocks unrecognized missing assets', () => {
  const plan = planBaChapterAssets({
    ...base,
    group: 11003,
    tables: { backgrounds: [{ Name: 1, BGType: 'BlurRT', BGFileName: '' }] },
  });
  expect(plan.assets.blurBackgrounds).toEqual([1]);
  expect(plan.assets.sourceGaps).toBeUndefined();
  expect(plan.missing).toEqual([{ kind: 'background', reference: '2' }]);
});

it('applies the missing JP background only to the verified row of group 2004403', () => {
  const rows = Array.from({ length: 55 }, (_, i) => ({
    BGName: i === 54 ? 1007327460 : 0,
  }));
  const plan = planBaChapterAssets({ ...base, group: 2004403, rows });
  expect(plan.assets.sourceGaps).toMatchObject([
    { row: 54, value: 1007327460 },
  ]);
  expect(plan.missing).toEqual([]);
  expect(
    planBaChapterAssets({ ...base, group: 2004403, rows: rows.slice(1) })
      .missing,
  ).toEqual([{ kind: 'background', reference: '1007327460' }]);
});

it('resolves the fade key misplaced in live 11080 as a transition in both regions', () => {
  const rows = Array.from({ length: 230 }, () => ({
    ScriptKr: '#wait;1',
    Transition: 0,
    Sound: '',
  }));
  rows[229] = { ScriptKr: '#all;hide', Transition: 0, Sound: 'fade1' };
  const transition = {
    Name: 1122508889,
    TransitionIn: 'fade',
    TransitionOut: 'fade',
    TransitionInDuration: 1000,
    TransitionOutDuration: 1000,
  };
  for (const region of ['jp', 'gl'] as const) {
    const plan = planBaChapterAssets({
      ...base,
      group: 11080,
      rows,
      region,
      tables: { transitions: [transition] },
    });
    expect(plan.missing).toEqual([]);
    expect(plan.assets.transitions[transition.Name]).toMatchObject({
      TransitionIn: 'fade',
      TransitionOut: 'fade',
      TransitionInDuration: 1000,
      TransitionOutDuration: 1000,
    });
    expect(rows[229].Sound).toBe('fade1');
  }
});
