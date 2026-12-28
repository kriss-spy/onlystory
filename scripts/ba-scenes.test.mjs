import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { compileBaScenes, compileBaSceneSteps } from './ba-scenes.mjs';
import { baSourceGaps } from '../src/playback/ba/source-gaps.ts';
import { compileStory } from './ba-story.mjs';
import { localizeBaChapter } from './ba-localization.mjs';
import {
  TextureAtlas,
  AtlasAttachmentLoader,
  SkeletonBinary,
} from '@esotericsoftware/spine-webgl';

test('authored main-story timeline remains a declared barrier with its exact source path', () => {
  // Official group 13280 row 2; retain its native Unity scene identity.
  const path = 'ScCutScene/ScCutScene_13000_01';
  const source = {
    GroupId: 77,
    content: [
      {
        GroupId: 77,
        ScriptKr: `#timelineNS;${path}`,
        TextJp: '',
        SelectionGroup: 0,
      },
    ],
  };
  const chapter = compileStory(source, { DataList: [] });
  const node = chapter.nodes.find((node) => node.source?.row === 0);
  assert.ok(node.scene.autoAdvance);
  assert.equal(node.text.ja, '');
  const assets = { version: 1, region: 'JP', characters: {} };
  assert.throws(
    () => compileBaScenes(source, chapter, assets),
    /Missing BA cutscene capability declaration/,
  );
  const live = compileBaScenes(source, chapter, assets, { tolerant: true });
  assert.equal(live.assets.cutscenes[path].supported, false);
  assert.equal(live.assets.cutscenes[path].reason, live.warnings[0].reason);
  assert.equal(assets.cutscenes, undefined);
  assert.equal(live.diagnostics[0].detail, live.warnings[0].reason);
  assert.equal(live.warnings[0].path, path);
  const reason =
    'The original native Unity 3D scene requires an unavailable renderer.';
  const program = compileBaScenes(source, chapter, {
    ...assets,
    cutscenes: { [path]: { supported: false, reason } },
  });
  assert.deepEqual(program.warnings, [
    { type: 'unsupported-cutscene', row: 0, path, reason },
  ]);
  assert.equal(program.steps[0].rows[0].ScriptKr, source.content[0].ScriptKr);
});

test('keeps leading, middle and trailing branch commands on the selected path', () => {
  const row = (ScriptKr, TextJp = '', SelectionGroup = 0) => ({
    GroupId: 77,
    ScriptKr,
    TextJp,
    SelectionGroup,
  });
  const source = {
    GroupId: 77,
    content: [
      row('[s1] A\n[s2] B', '[s1] A\n[s2] B'),
      row('#wait;10', '', 1),
      row('#na;A', 'A', 1),
      row('#wait;20', '', 1),
      row('#na;AA', 'AA', 1),
      row('#wait;30', '', 1),
      row('#wait;40', '', 2),
      row('#na;B', 'B', 2),
      row('#wait;50', '', 2),
      row('#wait;60'),
      row('#na;join', 'join'),
      // Numbered response labels are local to the immediately following blocks.
      row('[s1] C\n[s2] D', '[s1] C\n[s2] D'),
      row('#na;C', 'C', 1),
      row('#na;D', 'D', 2),
      row('#na;end', 'end'),
    ],
  };
  const chapter = compileStory(source, { DataList: [] });
  const program = compileBaScenes(source, chapter, {
    version: 1,
    region: 'JP',
    characters: {},
  });
  const byId = new Map(program.steps.map((step) => [step.id, step]));
  assert.deepEqual(
    byId.get('77:2').rows.map((r) => r.row),
    [1, 2],
  );
  assert.deepEqual(
    byId.get('77:4').rows.map((r) => r.row),
    [3, 4],
  );
  assert.deepEqual(
    byId.get('77:4').afterRows.map((r) => r.row),
    [5],
  );
  assert.deepEqual(
    byId.get('77:7').rows.map((r) => r.row),
    [6, 7],
  );
  assert.deepEqual(
    byId.get('77:7').afterRows.map((r) => r.row),
    [8],
  );
  assert.deepEqual(
    byId.get('77:10').rows.map((r) => r.row),
    [9, 10],
  );
  assert.equal(chapter.nodes.find((node) => node.id === '77:4').next, '77:10');
  assert.equal(chapter.nodes.find((node) => node.id === '77:7').next, '77:10');
  assert.deepEqual(
    chapter.nodes
      .find((node) => node.id === '77:11')
      .choices.map((choice) => choice.next),
    ['77:12', '77:13'],
  );
  const play = (ids) =>
    ids
      .flatMap((id) => [
        ...byId.get(id).rows,
        ...(byId.get(id).afterRows ?? []),
      ])
      .map((r) => r.row);
  assert.deepEqual(
    play(['77:0', '77:2', '77:4', '77:10']),
    [0, 1, 2, 3, 4, 5, 9, 10],
  );
  assert.deepEqual(play(['77:0', '77:7', '77:10']), [0, 6, 7, 8, 9, 10]);
});

const root = new URL('../public/private/ba-jp/11000/', import.meta.url);
const read = async (name) =>
  JSON.parse(await fs.readFile(new URL(name, root), 'utf8'));
test('requires packaged emotion art and rejects unknown visual effects before publishing', () => {
  const source = { content: [{ ScriptKr: '#3;em;[땀]' }] };
  const chapter = {
    id: 'ba-jp-event',
    nodes: [{ id: 'event:0', source: { row: 0 } }],
  };
  const assets = {
    version: 1,
    region: 'JP',
    characters: {},
    emotions: {
      Emoji_Sweat_1: '/sweat.png',
      Emoji_Sweat_2: '/sweat-small.png',
    },
  };
  assert.equal(compileBaScenes(source, chapter, assets).steps.length, 1);
  assert.throws(
    () => compileBaScenes(source, chapter, { ...assets, emotions: {} }),
    /Missing BA emotion/,
  );
  source.content[0].ScriptKr = '#3;em;[unknown]';
  assert.throws(
    () => compileBaScenes(source, chapter, assets),
    /Unsupported BA emotion/,
  );
  source.content[0].ScriptKr = '#3;fx;{unknown}';
  assert.throws(
    () => compileBaScenes(source, chapter, assets),
    /Unsupported BA actor effect/,
  );
  source.content[0] = { ScriptKr: '', PopupFileName: 'popup' };
  assert.throws(
    () => compileBaScenes(source, chapter, assets),
    /Missing BA popup/,
  );
  source.content[0] = { ScriptKr: '', Transition: 1 };
  assert.throws(
    () =>
      compileBaScenes(source, chapter, {
        ...assets,
        transitions: { 1: { TransitionIn: '1', TransitionOut: 'fade' } },
      }),
    /Unsupported BA TransitionIn/,
  );
});
let available = true;
try {
  await fs.access(new URL('assets.json', root));
} catch {
  available = false;
}
test(
  'real prologue accounts for every source row and validates every packaged byte',
  { skip: !available },
  async () => {
    const [source, names, assets] = await Promise.all(
      ['source.json', 'characters.json', 'assets.json'].map(read),
    );
    const chapter = compileStory(source, names);
    const program = compileBaScenes(source, chapter, assets);
    assert.deepEqual(
      program.steps.flatMap((s) => s.rows.map((r) => r.row)),
      source.content.map((_, i) => i),
    );
    assert.equal(Object.keys(assets.voices).length, 118);
    assert.equal(Object.keys(assets.characters).length, 6);
    for (const file of assets.files) {
      const bytes = await fs.readFile(
        new URL('../public' + file.url, import.meta.url),
      );
      assert.equal(bytes.length, file.bytes, file.url);
      assert.equal(
        createHash('sha256').update(bytes).digest('hex'),
        file.sha256,
        file.url,
      );
    }
    for (const [name, asset] of Object.entries(assets.characters)) {
      const atlas = new TextureAtlas(
        await fs.readFile(
          new URL('../public' + asset.atlas, import.meta.url),
          'utf8',
        ),
      );
      const skeleton = new SkeletonBinary(
        new AtlasAttachmentLoader(atlas),
      ).readSkeletonData(
        await fs.readFile(
          new URL('../public' + asset.skeleton, import.meta.url),
        ),
      );
      assert.ok(skeleton.findAnimation('Idle_01'), name);
      for (const row of source.content)
        for (const line of row.ScriptKr.split('\n')) {
          const parts = line.split(';');
          if (
            /^[1-5]$/.test(parts[0]) &&
            parts[1] === name &&
            /^\d\d$/.test(parts[2])
          )
            assert.ok(skeleton.findAnimation(parts[2]), `${name}: ${parts[2]}`);
        }
    }
    const missing = structuredClone(assets);
    delete missing.backgrounds[source.content.find((r) => r.BGName).BGName];
    assert.throws(
      () => compileBaScenes(source, chapter, missing),
      /Missing BA BGName/,
    );
    const unknown = structuredClone(source);
    unknown.content[0].BGEffect = 123;
    assert.throws(
      () => compileBaScenes(unknown, chapter, assets),
      /Unsupported BA background effect/,
    );
  },
);

test('compileBaScenes tolerant mode degrades unknown expressions, emotions, effects, and missing media', () => {
  const source = {
    GroupId: 990200,
    content: [
      {
        GroupId: 990200,
        SelectionGroup: 0,
        BGName: 999999,
        BGMId: 8888,
        Sound: 'Missing_SE',
        VoiceJp: 'Missing_Voice',
        Transition: 0,
        BGEffect: 777777,
        ScriptKr:
          '1;Arona;99;Hi\n#1;em;FutureEmoji\n#1;fx;FutureActorFx\n#fx;FutureGlobalFx',
        TextJp: 'こんにちは',
      },
    ],
  };
  const chapter = {
    id: 'ba-jp-990200',
    nodes: [{ id: '990200:0', source: { row: 0 } }, { id: '990200:end' }],
  };
  const assets = {
    version: 1,
    region: 'JP',
    backgrounds: {},
    characters: {
      Arona: { model: 'arona_spr', expressionNames: ['01', '02'] },
    },
    music: {},
    sounds: {},
    voices: {},
    emotions: {},
    effects: {},
    transitions: {},
    files: [],
  };

  // Strict mode rejects missing background
  assert.throws(() => compileBaScenes(source, chapter, assets));

  // Tolerant mode succeeds and records structured diagnostics + degradation warnings
  const program = compileBaScenes(source, chapter, assets, { tolerant: true });
  assert.equal(program.id, 'ba-jp-990200');
  assert.equal(program.steps[0].rows[0].BGName, 0);
  assert.equal(source.content[0].BGName, 999999);
  assert.equal(program.steps.length, 2);
  const codes = new Set(program.diagnostics.map((d) => d.code));
  assert.ok(codes.has('missing-bgname'));
  assert.ok(codes.has('missing-bgm'));
  assert.ok(codes.has('missing-sound'));
  assert.ok(codes.has('missing-voicejp'));
  assert.ok(codes.has('unsupported-bg-effect'));
  assert.ok(codes.has('unknown-expression'));
  assert.ok(codes.has('unknown-emotion'));
  assert.ok(codes.has('unsupported-actor-effect'));
  assert.ok(codes.has('unsupported-scene-effect'));
  assert.ok(
    program.warnings.some((w) => w.behavior === 'keep-previous-expression'),
  );
  assert.ok(
    program.warnings.some((w) => w.behavior === 'omit-unknown-emotion'),
  );
  assert.ok(
    program.warnings.some(
      (w) => w.behavior === 'omit-unsupported-actor-effect',
    ),
  );
});

test('command-only timeline passages on a branch run once (Global group 54)', () => {
  const source = {
    GroupId: 54,
    content: [0, 1, 2].map((i) => ({
      GroupId: 54,
      ScriptKr: '#timelineNS;Scene' + i,
      TextJp: '',
      SelectionGroup: 2,
    })),
  };
  const nodes = source.content.map((_, row) => ({
    id: '54:' + row,
    source: { row },
  }));
  const steps = compileBaSceneSteps(source, { nodes });
  assert.deepEqual(
    steps.map((step) => step.rows.map((r) => r.row)),
    [[0], [1], [2]],
  );
  assert.ok(steps.every((step) => !step.afterRows));
});
test('keeps the blur render target and actor effects in live playback', () => {
  const source = {
    GroupId: 123,
    content: [
      { BGName: 5, BGEffect: 866423043, ScriptKr: '#1;fx;glitch\n#2;fx;{Kei}' },
    ],
  };
  const chapter = {
    id: 'ba-jp-123',
    nodes: [{ id: '123:0', source: { row: 0 } }],
  };
  const scene = compileBaScenes(source, chapter, {
    region: 'JP',
    version: 1,
    blurBackgrounds: [5],
  });
  assert.equal(scene.steps[0].rows[0].blurBackground, true);
  assert.equal(scene.steps[0].rows[0].BGName, 0);
  assert.equal(source.content[0].BGName, 5);
  assert.deepEqual(scene.warnings ?? [], []);
});

test('uses middle horizontal swipe transition variants only with authored wipe resources', () => {
  const source = {
    GroupId: 77,
    content: [
      {
        GroupId: 77,
        ScriptKr: '#na;A',
        TextJp: 'A',
        SelectionGroup: 0,
        Transition: 3096953272,
      },
    ],
  };
  const chapter = compileStory(source, { DataList: [] });
  for (const mode of ['7', '8', '9']) {
    const transition = {
      TransitionIn: mode,
      TransitionOut: mode,
      TransitionInResource: 'Effect/UI/BGFX/UI_FX_HorSwipe_M_In',
      TransitionOutResource: 'Effect/UI/BGFX/UI_FX_HorSwipe_M_Out',
    };
    const assets = {
      version: 1,
      region: 'JP',
      characters: {},
      transitions: { 3096953272: transition },
    };
    assert.doesNotThrow(() => compileBaScenes(source, chapter, assets));
    transition.TransitionInResource = 'Effect/UI/BGFX/Unknown';
    assert.throws(
      () => compileBaScenes(source, chapter, assets),
      /Unsupported BA TransitionIn/,
    );
  }
});
test('live 11080 uses the real fade transition for a misplaced Sound while keeping pinned data unchanged', () => {
  const source = {
    GroupId: 11080,
    content: Array.from({ length: 230 }, (_, i) => ({
      GroupId: 11080,
      ScriptKr: i === 229 ? '#all;hide' : '#na;A',
      TextJp: i === 229 ? '' : 'A',
      SelectionGroup: 0,
      Transition: 0,
      Sound: i === 229 ? 'fade1' : '',
    })),
  };
  const chapter = compileStory(source, { DataList: [] }, { tolerant: true });
  const assets = {
    version: 1,
    region: 'JP',
    characters: {},
    transitions: {
      1122508889: { TransitionIn: 'fade', TransitionOut: 'fade' },
    },
  };
  const live = compileBaScenes(source, chapter, assets, { tolerant: true });
  assert.equal(live.diagnostics, undefined);
  assert.equal(live.steps.at(-1).rows.at(-1).Transition, 1122508889);
  assert.equal(live.steps.at(-1).rows.at(-1).Sound, '');
  assert.equal(source.content[229].Sound, 'fade1');
  const absent = compileBaScenes(
    source,
    chapter,
    { ...assets, transitions: {} },
    { tolerant: true },
  );
  assert.equal(absent.diagnostics[0].code, 'missing-sound');
});

test('Himari can repeat her current S2 bank only after a matching placement on the same branch', () => {
  const source = {
    GroupId: 90000095,
    content: [
      '3;히마리;S2_03\n#wait;1000',
      '3;히마리;S2\n#3;em;[...]\n#wait;3000',
    ].map((ScriptKr) => ({ GroupId: 90000095, SelectionGroup: 0, ScriptKr })),
  };
  const chapter = { id: 'ba-jp-90000095', nodes: [{ id: '90000095:end' }] };
  const assets = {
    version: 1,
    region: 'JP',
    characters: {
      히마리: {
        model: 'CH0159_spr',
        expressionNames: ['03', 'Eye_Close_S2_01', 'S2_03'],
      },
    },
  };
  const compile = () =>
    compileBaScenes(source, chapter, assets, { tolerant: true });
  assert.equal(compile().diagnostics, undefined);
  source.content[0].SelectionGroup = 1;
  assert.equal(compile().diagnostics[0].code, 'unknown-expression');
  source.content[0].SelectionGroup = 0;
  for (const ScriptKr of ['3;히마리;03', '5;히마리;S2_03', '#wait;1000']) {
    source.content[0].ScriptKr = ScriptKr;
    assert.equal(compile().diagnostics[0].code, 'unknown-expression');
  }
});

test('62100 keeps its title and actors while recording two misplaced episode 11 title hashes', () => {
  const content = [
    { ScriptKr: '#title;10화;둥지', TextJp: '第10話;巣', BGEffect: 819177196 },
    { ScriptKr: '#2;a\n#4;a\n#wait;1000', TextJp: '', BGEffect: 4089754957 },
  ];
  const original = structuredClone(content);
  const compile = (GroupId, rows) =>
    compileBaScenes(
      { GroupId, content: rows },
      { id: 'ba-jp-' + GroupId, nodes: [{ id: 'end' }] },
      { version: 1, region: 'JP' },
      { tolerant: true },
    );
  const scene = compile(62100, content);
  assert.equal(scene.diagnostics, undefined);
  assert.deepEqual(
    scene.steps[0].rows,
    original.map((data, row) => ({ ...data, row, BGEffect: 0 })),
  );
  assert.deepEqual(
    scene.sourceCorrections.map((c) => [c.row, c.field, c.from, c.to]),
    [
      [0, 'BGEffect', 819177196, 0],
      [1, 'BGEffect', 4089754957, 0],
    ],
  );
  assert.deepEqual(content, original);
  const pinned = compileBaScenes(
    { GroupId: 62100, content },
    { id: 'ba-jp-62100', nodes: [{ id: 'end' }] },
    { version: 1, region: 'JP', sourceGaps: baSourceGaps(62100) },
  );
  assert.deepEqual(
    pinned.steps[0].rows.map((row) => row.BGEffect),
    [819177196, 4089754957],
  );
  for (const mismatch of [
    compile(62110, content),
    compile(62100, [content[0], { ...content[1], BGEffect: 123 }]),
  ]) {
    assert.equal(
      mismatch.diagnostics.filter((x) => x.code === 'unsupported-bg-effect')
        .length,
      2,
    );
    assert.equal(mismatch.steps[0].rows[0].BGEffect, 819177196);
  }
});

test('a timeline recording must be inventoried in this chapter, and interactive scenes still warn', () => {
  const path = 'ScCutScene/ScCutScene_90002000_02';
  const source = {
    GroupId: 10052155,
    content: [
      {
        GroupId: 10052155,
        ScriptKr: '#timelineNS;' + path,
        TextJp: '',
        SelectionGroup: 0,
      },
    ],
  };
  const chapter = compileStory(source, { DataList: [] });
  const url =
    '/private/ba-live/10052155/media/cutscenes/ScCutScene_90002000_02.mp4';
  const compile = (location, files) =>
    compileBaScenes(
      source,
      chapter,
      {
        version: 1,
        region: 'JP',
        characters: {},
        cutscenes: { [path]: { supported: true, url: location } },
        files,
      },
      { tolerant: true },
    );
  assert.throws(() => compile(url, []), /Invalid BA cutscene render/);
  const other = url.replace('ba-live', 'ba-gl');
  assert.throws(
    () => compile(other, [{ url: other }]),
    /Invalid BA cutscene render/,
  );
  const program = compile(url, [{ url }]);
  assert.equal(program.diagnostics[0].code, 'noninteractive-cutscene');
  assert.equal(program.steps[0].rows[0].ScriptKr, source.content[0].ScriptKr);
});

test('recorded client face holds preserve dialogue and motion only on the verified branch', () => {
  for (const [
    GroupId,
    row,
    SelectionGroup,
    slot,
    actor,
    previous,
    face,
    model,
  ] of [
    [10000090, 54, 0, 4, '이즈나 무소속', '01', '61', 'izuna_spr'],
    [1300805, 5, 0, 3, '세리카', '08', '21', 'serika_spr'],
    [1601002, 30, 4, 4, '히비키', '02', '21', 'hibiki_spr'],
    [80000119, 48, 0, 3, '시로코 테러', '02', '91', 'CH0263_spr'],
  ]) {
    const content = Array.from({ length: row + 1 }, () => ({
      ScriptKr: '',
      SelectionGroup: 0,
    }));
    const prefix = slot + ';' + actor + ';';
    content[row - 1] = {
      SelectionGroup,
      ScriptKr: prefix + previous + ';before',
    };
    const original = prefix + face + ';dialogue\n#' + slot + ';m3';
    content[row] = { SelectionGroup, ScriptKr: original };
    const expressionNames = [previous];
    const compile = () =>
      compileBaScenes(
        { GroupId, content },
        { id: String(GroupId), nodes: [{ id: 'current', source: { row } }] },
        {
          version: 1,
          region: 'JP',
          characters: { [actor]: { model, expressionNames } },
        },
        { tolerant: true },
      );
    const scene = compile();
    assert.equal(scene.diagnostics, undefined);
    assert.equal(scene.warnings, undefined);
    assert.equal(
      scene.steps[0].rows.at(-1).ScriptKr,
      prefix + ';dialogue\n#' + slot + ';m3',
    );
    assert.equal(content[row].ScriptKr, original);
    content[row - 1].SelectionGroup++;
    assert.equal(compile().diagnostics[0].code, 'unknown-expression');
    content[row - 1].SelectionGroup--;
    expressionNames.push(face);
    assert.equal(compile().steps[0].rows.at(-1).ScriptKr, original);
  }
});

test('Seia skips the malformed line in both locales without shifting source IDs', () => {
  const GroupId = 1011003;
  const content = Array.from({ length: 49 }, () => ({
    GroupId,
    SelectionGroup: 0,
    ScriptKr: '',
    TextJp: '',
    TextEn: '',
  }));
  const names = {
    DataList: [{ NameKR: '세이아', NameJP: 'セイア', NameEN: 'Seia' }],
  };
  const malformed =
    '3;세이아;012모처럼의 깜짝선물을 드릴 생각에, 저도 조금은 들떴었는데 말이에요.';
  for (const [i, ScriptKr] of [
    '3;세이아;99;before',
    malformed,
    '3;세이아;04;after',
  ].entries())
    Object.assign(content[46 + i], {
      ScriptKr,
      TextJp: 'ja' + i,
      TextEn: 'en' + i,
    });
  const source = { GroupId, content };
  const chapter = compileStory(source, names);
  localizeBaChapter(chapter, source, source, names);
  assert.equal(chapter.nodes[0].next, '1011003:48');
  assert.equal(chapter.nodes[1].text.en, 'en2');
  assert.equal(chapter.coverage.sourceRows, 49);
  assert.equal(chapter.rows[47].kind, 'command');
  const scene = compileBaScenes(source, chapter, {
    version: 1,
    region: 'JP',
    characters: { 세이아: { expressionNames: ['99', '04'] } },
  });
  assert.deepEqual(
    scene.steps[1].rows.map((r) => r.row),
    [47, 48],
  );
  assert.equal(scene.steps[1].rows[0].ScriptKr, '');
  assert.equal(scene.steps[1].rows[0].TextJp, '');
  assert.equal(scene.rowLocales.en[47], '');
  assert.equal(content[47].ScriptKr, malformed);
  assert.equal(content[47].TextEn, 'en1');
  content[47].ScriptKr = '3;세이아;01;corrected';
  assert.equal(compileStory(source, names).nodes[0].next, '1011003:47');
});

test('only a declared reference outage allows a pinned UnderFire effect without its textures', () => {
  const source = {
    GroupId: 77,
    content: [
      {
        GroupId: 77,
        BGEffect: 3134544579,
        ScriptKr: '#na;A',
        TextJp: 'A',
        SelectionGroup: 0,
      },
    ],
  };
  const chapter = compileStory(source, { DataList: [] });
  const assets = {
    version: 1,
    region: 'JP',
    characters: {},
    sounds: { UI_FX_BG_UnderFire: 'cue.wav' },
  };
  assert.throws(
    () => compileBaScenes(source, chapter, assets),
    /Missing UnderFire texture/,
  );
  const program = compileBaScenes(source, chapter, assets, {
    missingReferenceArt: true,
  });
  assert.equal(program.diagnostics[0].code, 'missing-effect-texture');
  assert.equal(program.steps[0].rows[0].BGEffect, 3134544579);
  assert.throws(
    () =>
      compileBaScenes(
        source,
        chapter,
        { ...assets, sounds: {} },
        { missingReferenceArt: true },
      ),
    /Missing UnderFire sound/,
  );
});
