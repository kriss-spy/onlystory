import { importBaChapter, baRecipe } from '../src/downloads/ba.ts';
import {
  downloadPjskChapter,
  compileChapter,
  recipe,
} from '../src/downloads/pjsk.ts';

const json = (value) => new TextEncoder().encode(JSON.stringify(value));
const sha = async (bytes) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('');
const path = async (value) =>
  '/private/pjsk/assets/' + (await sha(json(value))) + '.json';
const originals = new Map();
const payload = (bytes, id) => {
  const result = new Uint8Array(bytes);
  new DataView(result.buffer).setUint32(0, id);
  return result;
};

async function baFixture(index) {
  const group = 9000 + index;
  const root = '/private/ba-jp/' + group;
  const inputs = [],
    outputs = [];
  async function add(filename, body) {
    const id = originals.size;
    const input = {
      id,
      filename,
      bytes: body.length,
      sha256: await sha(body),
      url: 'https://fixture.test/' + filename,
    };
    originals.set(id, body);
    inputs.push(input);
    return input;
  }
  const story = await add(
    'source.json',
    json({
      GroupId: group,
      content: [
        {
          GroupId: group,
          SelectionGroup: 0,
          ScriptKr: '',
          TextJp: 'Fixture',
          VoiceId: 0,
        },
      ],
    }),
  );
  const characters = await add('characters.json', json({ DataList: [] }));
  for (const media of baRecipe.outputs.filter((o) => o.kind === 'copy')) {
    const name = media.url.split('/').at(-1);
    const input = await add(name, payload(media.bytes, originals.size));
    outputs.push({
      kind: 'copy',
      input: input.id,
      url: root + '/media/' + name,
      sha256: input.sha256,
    });
  }
  return {
    version: 1,
    group,
    story: story.id,
    characters: characters.id,
    inputs,
    outputs,
    episode: {
      id: 'ba-jp-' + group,
      content: { url: root + '/chapter.json', sceneUrl: root + '/scene.json' },
    },
    assets: {
      version: 1,
      region: 'JP',
      backgrounds: {},
      bgm: {},
      sfx: {},
      voices: {},
      characters: {},
      popups: {},
      files: [],
    },
  };
}

async function pjskFixture(index) {
  const entry = {
    ...recipe.entry,
    id: 'fixture-' + index,
    scenarioId: 'scenario-' + index,
  };
  async function file(ext, body) {
    const sha256 = await sha(body);
    const sourceUrl = 'https://storage.sekai.best/fixture/' + sha256 + ext;
    originals.set(sourceUrl, body);
    return {
      bytes: body.length,
      sha256,
      sourceUrl,
      url: '/private/pjsk/assets/' + sha256 + ext,
    };
  }
  const source = {
    ScenarioId: entry.scenarioId,
    FirstBackground: '',
    FirstBgm: '',
    FirstLayout: [],
    AppearCharacters: [],
    Snippets: [{ Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 }],
    TalkData: [
      {
        Body: 'Fixture',
        WindowDisplayName: 'Speaker',
        Voices: [],
        Motions: [],
      },
    ],
    LayoutData: [],
    SpecialEffectData: [],
    SoundData: [],
  };
  const scenario = await file('.asset', json(source));
  const files = [];
  for (const media of recipe.media.files.filter(
    (f) => f.sourceUrl && f.url.endsWith('.mp3'),
  ))
    files.push(await file('.mp3', payload(media.bytes, originals.size)));
  const chapter = {
    version: 1,
    entry,
    scenario,
    models: [],
    media: {
      region: 'cn',
      backgrounds: {},
      music: {},
      voices: {},
      sounds: {},
      models: {},
      files,
    },
  };
  const { program, text } = compileChapter(source, chapter);
  chapter.program = { url: await path(program) };
  chapter.text = { url: await path(text) };
  return chapter;
}

export async function run(game, count) {
  const chapters = [];
  for (let i = 0; i < count; i++)
    chapters.push(await (game === 'ba' ? baFixture(i) : pjskFixture(i)));
  const requests = new Set();
  async function read(id) {
    const bytes = originals.get(id);
    if (!bytes || requests.has(id))
      throw Error('Unexpected or duplicate request ' + id);
    requests.add(id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return bytes.slice();
  }
  window.onlystoryDesktop = {
    readOriginal: async (id) => {
      const bytes = await read(id);
      await sha(bytes);
      return bytes;
    },
    prepareOriginal: async (id) => {
      const bytes = await read(id);
      return { kind: 'bytes', bytes, sha256: await sha(bytes), verified: true };
    },
    cancelDownloads: async () => {},
  };
  window.fetch = async (url) => new Response(await read(url));
  const cache = await caches.open('onlystory.media.v1');
  const signal = new AbortController().signal;
  const started = performance.now();
  const installed = await Promise.all(
    chapters.map((recipe) =>
      game === 'ba'
        ? importBaChapter({ recipe }, undefined, signal, () => {})
        : downloadPjskChapter({ recipe }, cache, signal, () => {}),
    ),
  );
  const elapsed = performance.now() - started;
  if (requests.size !== originals.size) throw Error('Missing source requests');
  const keys = new Set(
    (await cache.keys()).map((k) => new URL(k.url).pathname),
  );
  for (const url of installed.flat())
    if (!keys.has(url)) throw Error('Not installed ' + url);
  if (keys.size < originals.size) throw Error('Incomplete cache');
  return elapsed;
}
