import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import initSqlJs from 'sql.js';
import { scriptNameHash } from './ba-script-name.mjs';
import { compileStory } from './ba-story.mjs';
import {
  localizeBaChapter,
  liveEnglishCheck,
  matchBaChinese,
  localizeBaChinese,
  liveEnglishOverlayCheck,
  validateBaEnglishAlignment,
} from './ba-localization.mjs';
import {
  decodeRow,
  decryptDatabase,
  exportDatabaseChapter,
} from '../src/downloads/ba/database.mjs';
import { cachedDatabaseChapter } from '../src/downloads/ba/source-cache.mjs';
import globalSchema from './ba-gl-schema-1.93.json' with { type: 'json' };

const row = (ScriptKr, TextJp, SelectionGroup = 0) => ({
  GroupId: 77,
  ScriptKr,
  TextJp,
  SelectionGroup,
});
const source = () => ({
  GroupId: 77,
  content: [
    row('3;린;01;hello', 'こんにちは[wa:300]、[USERNAME]。'),
    row('[s1] yes\n[s2] no', '[s1] はい\n[s2] いいえ'),
    row('#na;yes', '進む', 1),
    row('#na;no', '待つ', 2),
  ],
});
const names = { DataList: [{ NameKR: '린', NameJP: 'リン', NameEN: 'Rin' }] };
const english = () => ({
  ...source(),
  content: source().content.map((r, i) => ({
    ...r,
    TextEn: ['Hello[wa:300], [USERNAME].', '[s1] Yes\n[s2] No', 'Go.', 'Wait.'][
      i
    ],
  })),
});

test('adds actual English text, speakers, choices and wait positions without changing passage identities or source bytes', () => {
  const original = source(),
    before = JSON.stringify(original);
  const chapter = compileStory(original, names),
    graph = chapter.nodes.map((n) => [
      n.id,
      n.next,
      n.choices?.map((c) => [c.id, c.next]),
    ]);
  assert.equal(chapter.nodes[0].text.en, '');
  localizeBaChapter(chapter, original, english(), names);
  assert.equal(JSON.stringify(original), before);
  assert.equal(chapter.nodes[0].text.en, 'Hello, [USERNAME].');
  assert.equal(chapter.nodes[0].speakerLocales.en, 'Rin');
  assert.equal(chapter.nodes[0].playerName.fallbackLocales.en, 'Sensei');
  assert.equal(chapter.nodes[1].choices[1].label.en, 'No');
  assert.deepEqual(
    chapter.nodes.map((n) => [
      n.id,
      n.next,
      n.choices?.map((c) => [c.id, c.next]),
    ]),
    graph,
  );
});

test('live JP overlays keep source rows intact and return only verified Global text', () => {
  const jp = source(),
    global = english();
  jp.content[0].TextJp = '今日は。';
  global.content[0].ScriptKr += '\n#wait;500';
  global.content[1].TextEn = '[ns1] Yes\n[ns2] No';
  jp.content.push(row('#wait;250', ''));
  global.content.push(row('#wait;150', ''));
  jp.content.push(row('#video;Movie;', '#video;Movie;'));
  global.content.push(row('#video;Movie;', ''));
  const before = structuredClone([jp, global]);
  const overlay = liveEnglishOverlayCheck(names);
  const text = overlay(jp, global);
  assert.deepEqual(
    text,
    global.content.map((r) => r.TextEn ?? ''),
  );
  assert.deepEqual([jp, global], before);
  assert.equal(
    liveEnglishOverlayCheck({ DataList: [] })(jp, global),
    undefined,
  );
  const chapter = compileStory(jp, names);
  const localized = localizeBaChapter(
    chapter,
    jp,
    {
      ...jp,
      content: jp.content.map((r, i) => ({ ...r, TextEn: text[i] })),
    },
    names,
  );
  assert.equal(localized.nodes[0].speakerLocales.en, 'Rin');
  assert.equal(localized.nodes[1].choices[1].label.en, 'No');
  assert.deepEqual(localized.rowLocales.en, text);
});

test('withholds the whole live JP overlay on malformed rows or uncertain matches', () => {
  const overlay = liveEnglishOverlayCheck(names);
  for (const alter of [
    (jp) => {
      jp.content[0].GroupId++;
    },
    (jp) => {
      delete jp.content[2].TextJp;
    },
    (jp) => {
      jp.content[0].TextJp = '';
    },
    (jp) => {
      jp.content[0].ScriptKr = '3;린;01';
    },
    (jp) => {
      jp.content[1].TextJp = '[s2] いいえ\n[s1] はい';
    },
    (jp, gl) => {
      jp.content[0].SelectionGroup = gl.content[0].SelectionGroup = -1;
    },
    (jp, gl) => {
      jp.content[0].ScriptKr = gl.content[0].ScriptKr = '#wait;50';
      gl.content[0].TextJp = '別の文章';
    },
    (_, gl) => {
      gl.content[2] = null;
    },
    (_, gl) => {
      gl.content[0].TextEn = '[wa:100]';
    },
    (_, gl) => {
      gl.content[1].TextEn = '[s1] Yes\n[s2] [wa:100]';
    },
    (_, gl) => {
      gl.content[1].TextEn = '[as1] Yes\n[as2] No';
    },
    (_, gl) => {
      gl.content[1].TextJp = '[s2] いいえ\n[s1] はい';
    },
    (_, gl) => {
      gl.content[2].TextEn = 42;
    },
    (_, gl) => {
      gl.content[0].TextEn = '#Q;린;Unrelated quiz';
    },
    (jp, gl) => {
      jp.content[1].ScriptKr = gl.content[1].ScriptKr = '[s1]\n[s2] no';
    },
    (jp, gl) => {
      jp.content[1].ScriptKr = gl.content[1].ScriptKr = '[s1] yes\n[s1] no';
      jp.content[1].TextJp = gl.content[1].TextJp = '[s1] はい\n[s1] いいえ';
      gl.content[1].TextEn = '[s1] Yes\n[s1] No';
    },
    (_, gl) => gl.content.reverse(),
    (_, gl) => gl.content.pop(),
  ]) {
    const jp = source(),
      global = english();
    alter(jp, global);
    assert.equal(overlay(jp, global), undefined, String(alter));
  }
  assert.equal(overlay(source(), undefined), undefined);
});

test('Global quizzes translate the prompt and answers without changing retry branches', () => {
  const quiz = {
    GroupId: 77,
    content: [
      row('#jumppivot;1', ''),
      row('#Q;린;Q\n[as2] B\n[as1] A', '質問\n[as2] い\n[as1] あ'),
      row('#na;B', '違う', 2),
      row('#jump;1', '', 2),
      row('#na;A', '正しい', 1),
      row('#na;join', '合流'),
    ].map((r, i) => ({
      ...r,
      TextEn: [
        '',
        '#Q;린;Question?\n[as2] Two\n[as1] One',
        'Retry.',
        '',
        'Correct.',
        'Done.',
      ][i],
    })),
  };
  const check = liveEnglishCheck(names);
  assert.equal(check(quiz), true);
  const overlay = liveEnglishOverlayCheck(names);
  const jp = structuredClone(quiz);
  for (const entry of jp.content) delete entry.TextEn;
  assert.deepEqual(
    overlay(jp, quiz),
    quiz.content.map((r) => r.TextEn),
  );
  for (const [index, script] of [
    [0, '#jumppivot;2'],
    [1, '#Q;다른사람;Q\n[as2] B\n[as1] A'],
    [1, '#Q;린;Q\n[as1] B\n[as2] A'],
    [3, '#jump;2'],
    [3, '#wait;1'],
  ]) {
    const changed = structuredClone(jp);
    changed.content[index].ScriptKr = script;
    assert.throws(
      () => validateBaEnglishAlignment(changed, quiz),
      /BA English/,
    );
    assert.equal(overlay(changed, quiz), undefined);
  }
  const malformed = structuredClone(quiz);
  malformed.content[3].ScriptKr = '#jump;2';
  assert.equal(check(malformed), false);
  const chapter = compileStory(quiz, names, { tolerant: true });
  localizeBaChapter(chapter, quiz, quiz, names);
  const [prompt, wrong, right, join] = chapter.nodes;
  assert.equal(prompt.text.en, 'Question?');
  assert.deepEqual(
    prompt.choices.map((c) => [c.label.en, c.next]),
    [
      ['Two', wrong.id],
      ['One', right.id],
    ],
  );
  assert.equal(wrong.next, prompt.id);
  assert.equal(right.next, join.id);
  quiz.content[1].TextEn = '#Q;린;Question?\n[as1] One\n[as2] Two';
  assert.equal(check(quiz), false);
});

test('withholds incomplete, reordered, wrong-speaker and wrong-branch translations', () => {
  for (const alter of [
    (s) => s.content.pop(),
    (s) => {
      s.content[0].TextEn = '';
    },
    (s) => {
      s.content[0].ScriptKr = '3;다른사람;01;changed';
    },
    (s) => {
      s.content[2].SelectionGroup = 2;
    },
    (s) => {
      s.content[1].TextEn = '[s1] Yes\n[s3] No';
    },
  ]) {
    const changed = english();
    alter(changed);
    assert.throws(
      () => validateBaEnglishAlignment(source(), changed),
      /BA English/,
    );
  }
});

test('accepts regional presentation timing and exact Japanese anchors with the same speaker and choice role', () => {
  const translated = english();
  translated.content[0].ScriptKr += '\n#wait;500';
  validateBaEnglishAlignment(source(), translated);
  translated.content[0].ScriptKr = '3;린;01;revised Korean typo';
  validateBaEnglishAlignment(source(), translated);
});

const originalPath = '.cache/ba-gl-assets/gl/android/raw/tables/ExcelDB.db';
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
test(
  'every advertised BA English chapter matches decoded official global rows and retains its complete JP graph',
  {
    skip: !fs.existsSync(originalPath)
      ? 'Acquire pinned global original database first'
      : false,
  },
  async () => {
    const encrypted = fs.readFileSync(originalPath);
    assert.equal(
      createHash('sha256').update(encrypted).digest('hex'),
      globalSchema.databaseSha256,
    );
    const plain = await decryptDatabase(
      encrypted,
      fs.readFileSync('.cache/ba-gl-source/key.txt', 'utf8').trim(),
    );
    const SQL = await initSqlJs();
    // Exercise the actual whole-database exporter, including unimported groups.
    // Retain just these two groups to avoid duplicating the whole source cache.
    const cache = new Map();
    const exported = new Set();
    globalThis.caches = {
      async open() {
        return {
          async match(key) {
            return cache.get(key)?.clone();
          },
          async put(key, value) {
            exported.add(key);
            if (/\/(11000|83300100100|characters)$/.test(key))
              cache.set(key, value.clone());
          },
        };
      },
    };
    const config = { schema: 'gl-1.93' };
    const originalChapter = await exportDatabaseChapter(
      plain,
      config,
      11000,
      () => {},
    );
    assert.equal(originalChapter.source.GroupId, 11000);
    assert.ok([...exported].some((key) => key.endsWith('/83300100100')));
    const largeGroup = await cachedDatabaseChapter(83300100100, config);
    assert.equal(largeGroup.source.GroupId, 83300100100);
    assert.ok(largeGroup.source.content.length);
    assert.ok(
      largeGroup.source.content.every((row) => row.GroupId === 83300100100),
    );
    const db = new SQL.Database(plain);
    try {
      const characters = {
        DataList: db
          .exec(
            'SELECT Bytes FROM ScenarioCharacterNameDBSchema ORDER BY rowid',
          )[0]
          .values.map(([b]) =>
            decodeRow(b, 'ScenarioCharacterNameExcel', globalSchema),
          ),
      };
      const episodes = read('src/generated/ba-stories.json');
      const released = new Set(
        read('.cache/ba-gl-source/availability.json').groups,
      );
      const statement = db.prepare(
        'SELECT Bytes FROM ScenarioScriptDBSchema WHERE GroupId=? ORDER BY rowid',
      );
      let advertised = 0;
      try {
        for (const episode of episodes) {
          if (!episode.textLocales.includes('en')) continue;
          assert.ok(
            released.has(Number(episode.id.replace('ba-jp-', ''))),
            `${episode.id} global release gate`,
          );
          advertised++;
          const group = Number(episode.id.replace('ba-jp-', ''));
          statement.bind([group]);
          const content = [];
          while (statement.step()) {
            const row = decodeRow(
              statement.get()[0],
              'ScenarioScriptExcel',
              globalSchema,
            );
            if (!row.TeenMode) content.push(row);
          }
          statement.reset();
          const folder = `public/private/ba-jp/${group}/`;
          const original = read(folder + 'source.json'),
            jpNames = read(folder + 'characters.json');
          const chapter = compileStory(original, jpNames);
          const identities = chapter.nodes.map((n) => [
            n.id,
            n.next,
            n.choices?.map((c) => [c.id, c.next]),
          ]);
          localizeBaChapter(
            chapter,
            original,
            { GroupId: group, content },
            characters,
          );
          const published = read(folder + 'chapter.json');
          for (const [i, node] of chapter.nodes.entries()) {
            assert.equal(
              published.nodes[i].text.en,
              node.text.en,
              `${node.id} English`,
            );
            assert.deepEqual(
              published.nodes[i].speakerLocales,
              node.speakerLocales,
              `${node.id} speaker`,
            );
            assert.deepEqual(
              published.nodes[i].choices?.map((c) => c.label.en),
              node.choices?.map((c) => c.label.en),
              `${node.id} choices`,
            );
          }
          assert.deepEqual(
            published.nodes.map((n) => [
              n.id,
              n.next,
              n.choices?.map((c) => [c.id, c.next]),
            ]),
            identities,
          );
          assert.deepEqual(
            read(folder + 'scenes.json').rowLocales.en,
            content.map((r) => r.TextEn ?? ''),
          );
        }
      } finally {
        statement.free();
      }
      assert.equal(
        advertised,
        read('docs/ba-english-verification.json').alignedChapters,
      );
    } finally {
      db.close();
    }
  },
);

test('mainland scripts supply text only, preserving both JP and English graph and timing', () => {
  const jp = source();
  const cn = [
    row('3;린;03;你好[wa:100]，[USERNAME]老师。\n#wait;500', ''),
    row('[ns1]前进\n[ns2]等等', ''),
    row('#na;出发。', '', 1),
    row('#na;稍等。', '', 2),
  ];
  const characterNames = new Map([[scriptNameHash('린'), '凛']]);
  const overlay = matchBaChinese(jp, cn, characterNames);
  assert.ok(overlay);
  const chapter = compileStory(jp, names);
  const graph = () =>
    chapter.nodes.map((n) => [
      n.id,
      n.next,
      n.choices?.map((c) => [c.id, c.next]),
    ]);
  const before = graph();
  localizeBaChapter(chapter, jp, english(), names);
  localizeBaChinese(chapter, jp, overlay);
  const [first, prompt] = chapter.nodes;
  assert.deepEqual(graph(), before);
  assert.deepEqual(first.speakerLocales, {
    en: 'Rin',
    ja: 'リン',
    'zh-CN': '凛',
  });
  assert.equal(first.text['zh-CN'], '你好，[USERNAME]老师。');
  assert.equal(first.playerName.fallbackLocales['zh-CN'], '玩家');
  assert.equal(first.text.en, 'Hello, [USERNAME].');
  assert.deepEqual(first.scene.textPausesLocales['zh-CN'], [
    { offset: 2, delay: 100 },
  ]);
  assert.deepEqual(first.scene.textPausesLocales.en, [
    { offset: 5, delay: 300 },
  ]);
  assert.deepEqual(
    prompt.choices.map((c) => c.label['zh-CN']),
    ['前进', '等等'],
  );
  assert.equal(chapter.rowLocales['zh-CN'][2], '出发。');
  assert.equal(chapter.rowLocales.en[2], 'Go.');
  assert.deepEqual(jp, source());

  for (const alter of [
    (rows) => rows.pop(),
    (rows) => {
      rows[0].GroupId++;
    },
    (rows) => {
      rows[0].ScriptKr = '3;아로나;03;你好';
    },
    (rows) => {
      rows[0].ScriptKr = '3;린;03;안녕하세요';
    },
    (rows) => {
      rows[0].ScriptKr = '3;린;03;[wa:100]';
    },
    (rows) => {
      rows[1].ScriptKr = '[s2]等等\n[s1]前进';
    },
    (rows) => {
      rows[1].ScriptKr = '[s1]前进\n[s2][wa:500]';
    },
    (rows) => {
      rows[2].SelectionGroup = 2;
    },
    (rows) => {
      rows[2].ScriptKr = '#na;凛;前进';
    },
    (rows) => {
      rows[3].ScriptKr = '#place;稍等。';
    },
  ]) {
    const changed = structuredClone(cn);
    alter(changed);
    assert.equal(matchBaChinese(jp, changed, characterNames), undefined);
  }
  assert.equal(matchBaChinese(jp, cn, new Map()), undefined);
});

test('mainland screen text retains markup without interpreting translated strings as commands', () => {
  const content = [
    row('#title;Title;A', '題;甲'),
    row('#place;Place', '場所'),
    row('#stm;[0,0];serial;64;Narration', '場面'),
    row('#na;린;Message', 'はい'),
    row('#video;1', '#video;1'),
    row('#wait;100', ''),
    row('#continued', ''),
  ];
  const scripts = [
    '#title;标题;甲',
    '#place;地点',
    '#stm;[0,0];serial;100;[log=린]文字[/log]',
    '#na;린;消息',
    '#video;1',
    '#wait;200',
    '#continued',
  ];
  const overlay = matchBaChinese(
    { GroupId: 77, content },
    scripts.map((s) => row(s, '')),
    new Map([[scriptNameHash('린'), '凛']]),
  );
  assert.deepEqual(overlay.text, [
    '标题;甲',
    '地点',
    '[log=린]文字[/log]',
    '消息',
    '',
    '',
    '待续...',
  ]);
});
