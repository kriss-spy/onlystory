import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  diffPjskCatalog,
  downloadDynamicPjskChapter,
  pjskMasterBase,
  syncPjskLiveCatalog,
} from './pjsk-live';
import { runCatalogMetadataSync } from './startup-sync';
import { downloadPjskChapter, recipe } from './pjsk';
import type { Episode } from '../model';
import {
  getDynamicRecipe,
  getUserCatalogSnapshot,
  removeUserEpisodes,
  resetUserCatalogForTests,
  upsertUserCatalog,
} from './user-catalog';
import { compilePjskEpisode } from '../../scripts/pjsk-program.mjs';
import { loadEpisode } from '../content';
import { startSave } from '../model';
import { decodePjskText } from '../playback/pjsk/text';
import { decodeScenario } from '../../scripts/pjsk-scenario-core.mjs';

const androidPlugin = vi.hoisted(() => ({
  fetchAllowlisted: vi.fn(),
  release: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android' },
  registerPlugin: () => androidPlugin,
}));

function createStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function createCacheMock() {
  const store = new Map<string, Response>();
  return {
    store,
    cache: {
      put: async (key: string, res: Response) => {
        store.set(key, res.clone());
      },
      match: async (key: string) => store.get(key)?.clone(),
      delete: async (key: string) => store.delete(key),
    } as unknown as Cache,
  };
}

async function liveFixture() {
  const diff = diffPjskCatalog({
    region: 'cn',
    existingIds: new Set(),
    eventsRows: [{ id: 1, name: 'Test', assetbundleName: 'test', startAt: 0 }],
    eventStoriesRows: [
      {
        eventId: 1,
        assetbundleName: 'test',
        eventStoryEpisodes: [
          { id: 1, episodeNo: 1, title: 'Intro', scenarioId: 'intro' },
        ],
      },
    ],
  });
  await upsertUserCatalog(diff);
  const [episode] = diff.episodes;
  const recipe = diff.recipes[episode.id];
  const scenario = {
    ScenarioId: recipe.scenarioId,
    FirstLayout: [],
    AppearCharacters: [],
    LayoutData: [],
    SoundData: [],
    SpecialEffectData: [],
    Snippets: [{ Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 }],
    TalkData: [
      { Body: '你好！', WindowDisplayName: 'Test', Voices: [], Motions: [] },
    ],
  };
  return { episode, recipe, scenario, ...createCacheMock() };
}

describe('PJSK Live Sync, Dynamic Importer & Tolerant Compiler', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    await resetUserCatalogForTests();
  });

  afterEach(async () => {
    await resetUserCatalogForTests();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('diffs live Sekai-World master JSONs against existing IDs and generates cover URLs + recipes', () => {
    const diff = diffPjskCatalog({
      region: 'cn',
      eventsRows: [
        {
          id: 950,
          name: 'Starlight Encore',
          assetbundleName: 'event_starlight_950',
          startAt: Date.UTC(2026, 10, 15, 7, 0, 0),
          unit: 'idol',
        },
      ],
      eventStoriesRows: [
        {
          id: 950,
          eventId: 950,
          assetbundleName: 'event_starlight_950',
          eventStoryEpisodes: [
            {
              id: 95001,
              episodeNo: 1,
              title: 'Opening Stage',
              scenarioId: 'event_950_01',
            },
            {
              id: 95002,
              episodeNo: 2,
              title: 'Second Encore',
              scenarioId: 'event_950_02',
            },
          ],
        },
      ],
      eventStoryUnitsRows: [
        { eventStoryId: 950, unit: 'idol', eventStoryUnitRelation: 'main' },
      ],
      existingIds: new Set(['pjsk-cn-event-95001']),
    });

    expect(diff.episodes).toHaveLength(1);
    expect(diff.episodes[0].id).toBe('pjsk-cn-event-95002');
    expect(diff.episodes[0].story).toBe('Starlight Encore');
    expect(diff.episodes[0].group).toBe('idol');
    expect(diff.episodes[0].acquisition).toBe('pjsk-live-v1');
    expect(diff.episodes[0].userDiscovered).toBe(true);
    expect(diff.covers['pjsk:pjsk-cn-event-950']?.url).toBe(
      'https://storage.sekai.best/sekai-cn-assets/event_story/event_starlight_950/screen_image/banner_event_story.png',
    );
    expect(diff.recipes['pjsk-cn-event-95002']?.scenarioUrl).toContain(
      'event_story/event_starlight_950/scenario/event_950_02.asset',
    );
  });

  it('combines event and story unit matches before choosing a unique main unit', () => {
    const diff = diffPjskCatalog({
      region: 'cn',
      existingIds: new Set(['pjsk-cn-event-10']),
      eventsRows: [
        { id: 1, name: 'Test', assetbundleName: 'test', startAt: 0 },
      ],
      eventStoriesRows: ['10', '11', '12', '13'].map((id) => ({
        id,
        eventId: 1,
        assetbundleName: 'test',
        eventStoryEpisodes: [
          { id: Number(id), episodeNo: 1, title: id, scenarioId: id },
        ],
      })),
      eventStoryUnitsRows: [
        { eventStoryId: '1', unit: 'idol', eventStoryUnitRelation: 'main' },
        { eventStoryId: 11, unit: 'street', eventStoryUnitRelation: 'main' },
        { eventStoryId: 12, unit: 'idol', eventStoryUnitRelation: 'main' },
        { eventStoryId: 12, unit: 'street' },
        { eventStoryId: 13, unit: 'street' },
      ],
    });

    expect(diff.episodes.map(({ id, group }) => [id, group])).toEqual([
      ['pjsk-cn-event-11', 'mixed'],
      ['pjsk-cn-event-12', 'idol'],
      ['pjsk-cn-event-13', 'idol'],
    ]);
  });

  it('uses distinct units without a main and falls back only for unmatched events', () => {
    const eventsRows = ['idol', 'none', 'street', 'none'].map((unit, id) => ({
      id,
      unit,
      name: 'Test',
      assetbundleName: 'test',
      startAt: 0,
    }));
    const diff = diffPjskCatalog({
      region: 'cn',
      existingIds: new Set(),
      eventsRows,
      eventStoriesRows: eventsRows.map(({ id, assetbundleName }) => ({
        eventId: id,
        assetbundleName,
        eventStoryEpisodes: [
          { id, episodeNo: 1, title: 'Intro', scenarioId: 'intro' },
        ],
      })),
      eventStoryUnitsRows: [
        { eventStoryId: 0, unit: 'street' },
        { eventStoryId: 0, unit: 'street' },
        { eventStoryId: 1, unit: 'idol' },
        { eventStoryId: 1, unit: 'street' },
      ],
    });

    expect(diff.episodes.map((episode) => episode.group)).toEqual([
      'street',
      'mixed',
      'street',
      undefined,
    ]);
  });

  function concertFetch(): typeof fetch {
    const scenarioJson = {
      ScenarioId: 'event_951_01',
      FirstBackground: 'bg_stage_01',
      FirstBgm: 'bgm_live_01',
      FirstLayout: [],
      AppearCharacters: [{ Character2dId: 5, CostumeType: '05haruka_normal' }],
      Snippets: [
        { Action: 6, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 0 }, // unknown effect type 999
        { Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 },
      ],
      TalkData: [
        {
          Body: 'Welcome to the live concert!',
          WindowDisplayName: 'Haruka',
          Voices: [
            { Character2dId: 5, VoiceId: 'voice_missing_404', Volume: 1 },
          ],
          Motions: [],
        },
      ],
      LayoutData: [],
      SpecialEffectData: [
        { EffectType: 999, StringVal: 'future_fx', Duration: 0 },
      ],
      SoundData: [],
    };

    const routes: Record<string, Response | (() => Response)> = {
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/events.json':
        () =>
          new Response(
            JSON.stringify([
              {
                id: 951,
                name: 'Live Concert Event',
                assetbundleName: 'event_concert_951',
                startAt: Date.UTC(2026, 11, 1, 7, 0, 0),
              },
            ]),
          ),
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/eventStories.json':
        () =>
          new Response(
            JSON.stringify([
              {
                id: 951,
                eventId: 951,
                assetbundleName: 'event_concert_951',
                eventStoryEpisodes: [
                  {
                    id: 95101,
                    episodeNo: 1,
                    title: 'Curtain Rise',
                    scenarioId: 'event_951_01',
                  },
                  {
                    id: 95102,
                    episodeNo: 2,
                    title: 'Encore',
                    scenarioId: 'event_951_02',
                  },
                ],
              },
            ]),
          ),
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/unitStories.json':
        () => new Response(JSON.stringify([])),
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/eventStoryUnits.json':
        () =>
          new Response(
            JSON.stringify([
              {
                eventStoryId: 951,
                unit: 'idol',
                eventStoryUnitRelation: 'main',
              },
            ]),
          ),
      'https://raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/character2ds.json':
        () =>
          new Response(
            JSON.stringify([{ id: 5, assetName: '05haruka', unit: 'idol' }]),
          ),
      'https://storage.sekai.best/sekai-live2d-assets/live2d/model_list.json':
        () => new Response(JSON.stringify([])),
      'https://storage.sekai.best/sekai-cn-assets/event_story/event_concert_951/scenario/event_951_01.asset':
        () => new Response(JSON.stringify(scenarioJson)),
      'https://storage.sekai.best/sekai-jp-assets/scenario/background/bg_stage_01/bg_stage_01.png':
        () => new Response(new Uint8Array([137, 80, 78, 71])),
      'https://storage.sekai.best/sekai-jp-assets/sound/scenario/bgm/bgm_live_01/bgm_live_01.mp3':
        () => new Response(new Uint8Array([73, 68, 51])),
    };

    return async (input) => {
      const handler = routes[String(input)];
      if (!handler) return new Response('Not Found', { status: 404 });
      return typeof handler === 'function' ? handler() : handler;
    };
  }

  it('restores only the removed Project SEKAI story on manual sync at the same version', async () => {
    const fetchImpl = concertFetch();
    const first = await syncPjskLiveCatalog({ fetchImpl });
    const [kept, removed] = getUserCatalogSnapshot().episodes;
    await removeUserEpisodes([removed.id], { cleanupCache: false });

    const result = await runCatalogMetadataSync({
      games: ['pjsk'],
      trigger: 'manual',
      fetchImpl,
    });
    expect(result.games.pjsk.version).toBe(first.version);
    expect(result.addedEpisodes).toBe(1);
    const { episodes, recipes } = getUserCatalogSnapshot();
    expect(episodes.map((e) => e.id)).toEqual([kept.id, removed.id]);
    expect(episodes[0]).toBe(kept);
    expect(recipes[removed.id]?.kind).toBe('pjsk-live');
  });

  it('keeps the last complete catalog and sync state when master tables are partial, stale or inconsistent', async () => {
    const fetchImpl = concertFetch();
    await syncPjskLiveCatalog({ fetchImpl });
    const previous = getUserCatalogSnapshot();
    const read = async (file: string) =>
      (await fetchImpl(pjskMasterBase() + file)).json();
    const [event] = await read('events.json');
    const [story] = await read('eventStories.json');
    for (const [name, body] of [
      ['events.json', new Response('[{')],
      ['events.json', Response.json([])],
      ['events.json', Response.json([event], { status: 206 })],
      ['events.json', Response.json([{ ...event, id: 950 }])],
      ['events.json', Response.json([{ ...event, name: null }])],
      ['eventStories.json', Response.json([{ ...story, eventId: 952 }])],
      [
        'eventStories.json',
        Response.json([
          {
            ...story,
            eventStoryEpisodes: story.eventStoryEpisodes.slice(0, 1),
          },
        ]),
      ],
    ] as const) {
      await expect(
        syncPjskLiveCatalog({
          fetchImpl: async (url) =>
            String(url).endsWith('/' + name) ? body : fetchImpl(url),
        }),
      ).rejects.toThrow();
      expect(getUserCatalogSnapshot()).toBe(previous);
    }
  });

  it('retries invalid Android master tables during sync and live import, keeping media on storage.sekai.best', async () => {
    const fixture = concertFetch();
    const local = new Map<string, Response>();
    const mirrors: string[] = [];
    androidPlugin.fetchAllowlisted.mockImplementation(
      async ({ url, mirror }: { url: string; mirror: boolean }) => {
        const { hostname, pathname } = new URL(url);
        if (mirror) mirrors.push(hostname + pathname);
        const github = hostname === 'raw.githubusercontent.com';
        const response =
          github && !mirror ? Response.json([{ id: 1 }]) : await fixture(url);
        const token = 'https://localhost/file/' + local.size;
        local.set(token, response);
        return {
          token,
          url: token,
          status: response.status,
          contentType: 'application/octet-stream',
        };
      },
    );
    vi.stubGlobal('fetch', async (url: string) => local.get(url)!);
    const result = await syncPjskLiveCatalog();
    expect(result.discoveredEpisodes).toBe(2);
    const [episode] = getUserCatalogSnapshot().episodes;
    const { cache } = createCacheMock();
    await downloadDynamicPjskChapter(
      episode,
      cache,
      new AbortController().signal,
      () => {},
    );
    expect(mirrors.sort()).toEqual(
      [
        'character2ds',
        'eventStories',
        'eventStoryUnits',
        'events',
        'unitStories',
      ].map(
        (table) =>
          'raw.githubusercontent.com/Sekai-World/sekai-master-db-cn-diff/main/' +
          table +
          '.json',
      ),
    );
    expect(androidPlugin.release).toHaveBeenCalledTimes(local.size);
  });

  it('still verifies pinned Android media after the browser deadline would have expired', async () => {
    vi.stubGlobal('navigator', {});
    const elapsed = new AbortController();
    const timer = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(elapsed.signal);
    androidPlugin.fetchAllowlisted.mockImplementationOnce(async () => {
      elapsed.abort(new DOMException('Browser deadline', 'TimeoutError'));
      return {
        token: 'slow',
        url: 'https://localhost/file/slow',
        status: 200,
        contentType: 'application/octet-stream',
      };
    });
    const read = vi.fn(async () => new Response('invalid file'));
    vi.stubGlobal('fetch', read);
    try {
      await expect(
        downloadPjskChapter(
          recipe.episode as Episode,
          createCacheMock().cache,
          new AbortController().signal,
          () => {},
          { maxConcurrentFiles: 1 },
        ),
      ).rejects.toThrow(/checksum/);
      expect(read).toHaveBeenCalledOnce();
      expect(androidPlugin.release).toHaveBeenCalledWith({ token: 'slow' });
    } finally {
      timer.mockRestore();
    }
  });

  it('syncs PJSK live catalog and dynamically imports & compiles a discovered chapter in tolerant mode', async () => {
    const fetchImpl = concertFetch();
    const syncResult = await syncPjskLiveCatalog({
      region: 'cn',
      fetchImpl,
    });
    expect(syncResult.discoveredEpisodes).toBe(2);
    expect(syncResult.discoveredEvents).toBe(1);

    const episode = getUserCatalogSnapshot().episodes.find(
      (e) => e.id === 'pjsk-cn-event-95101',
    )!;
    expect(episode).toBeDefined();
    expect(getDynamicRecipe(episode.id)?.kind).toBe('pjsk-live');

    const { cache, store } = createCacheMock();
    const installedFiles = await downloadDynamicPjskChapter(
      episode,
      cache,
      new AbortController().signal,
      () => {},
      { fetchImpl },
    );

    const recipe = getDynamicRecipe(episode.id)!;
    expect(recipe.kind).toBe('pjsk-live');
    if (recipe.kind === 'pjsk-live') {
      expect(installedFiles).toContain(recipe.programUrl);
      expect(installedFiles).toContain(recipe.textUrl);
      const program = await store.get(recipe.programUrl)!.json();
      const text = await store.get(recipe.textUrl)!.clone().json();
      expect(text.format).toBe('pjsk-text-v1');
      expect(text.nodes[0].text.en).toBe('Welcome to the live concert!');
      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('caches', { open: async () => cache });
      const chapter = await loadEpisode(episode, true);
      expect(startSave(chapter).frames[0].node).toBe(program.steps[0].id);
      expect(chapter.entryNodeId).toBe('event_951_01:1');
      expect(chapter.content?.count).toBe(program.steps.length);
      expect(chapter.assets).toContain(recipe.programUrl);
      expect(episode.content?.count).toBe(0);
      for (const invalid of [
        { ...text, assets: ['/private/pjsk/live/other/program.json'] },
        { ...text, nodes: text.nodes.slice(0, -1) },
        {
          ...text,
          nodes: [{ ...text.nodes[0], id: 'other:1' }, text.nodes[1]],
        },
      ])
        expect(() => decodePjskText(invalid, episode)).toThrow(
          'does not match',
        );
      // Unknown effect 999 & missing optional voice degraded gracefully with diagnostics!
      expect(
        program.diagnostics.some((d: any) => d.code === 'unknown-effect'),
      ).toBe(true);
      expect(program.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'missing-voice',
          detail: expect.stringContaining('storage.sekai.best'),
        }),
      );
    }
  });

  it('deduplicates shared model assets while rewriting each costume independently', async () => {
    const { episode, recipe, scenario, cache, store } = await liveFixture();
    const costumes = ['first', 'second'];
    const layout = costumes.map((CostumeType, i) => ({
      Character2dId: i + 1,
      CostumeType,
      MotionName: 'pose' + i,
    }));
    const model = {
      FileReferences: { Moc: 'body.moc3', Textures: ['skin.png', 'skin.png'] },
    };
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      requests.push(url);
      if (url === recipe.scenarioUrl)
        return new Response(
          '\uFEFF' + JSON.stringify({ ...scenario, FirstLayout: layout }),
        );
      if (url.endsWith('character2ds.json')) return Response.json([]);
      if (url.endsWith('model_list.json'))
        return Response.json(
          costumes.map((modelBase) => ({
            modelBase,
            modelPath: 'shared/model',
            modelFile: 'shared.model3.json',
          })),
        );
      if (url.endsWith('shared.model3.json')) return Response.json(model);
      if (url.endsWith('skin.png'))
        return new Response(new Uint8Array([0, 255, 127]));
      return new Response(url);
    };
    const progress = vi.fn();
    const files = await downloadDynamicPjskChapter(
      episode,
      cache,
      new AbortController().signal,
      progress,
      { fetchImpl, maxConcurrentFiles: 1 },
    );
    expect(files).toHaveLength(store.size);
    expect(new Set(files)).toEqual(new Set(store.keys()));
    const program = await store.get(recipe.programUrl)!.json();
    const text = await store.get(recipe.textUrl)!.json();
    expect(text.nodes[0].text.en).toBe('你好！');
    const { models, files: records } = program.media;
    expect(models.first.url).not.toBe(models.second.url);
    for (const [i, costume] of costumes.entries()) {
      const { FileReferences: refs } = await store
        .get(models[costume].url)!
        .json();
      expect(refs.Moc).toMatch(/^\/private\/pjsk\/assets\/[0-9a-f]{64}\.moc3$/);
      expect(refs.Textures).toHaveLength(2);
      expect(refs.Textures[1]).toBe(refs.Textures[0]);
      expect(refs.Motions.Motion).toHaveLength(1);
      expect(await store.get(refs.Motions.Motion[0].File)!.text()).toContain(
        '/pose' + i + '.motion3.json',
      );
      const texture = store.get(refs.Textures[0])!;
      expect(texture.headers.get('Content-Type')).toBe('image/png');
      expect(new Uint8Array(await texture.clone().arrayBuffer())).toEqual(
        new Uint8Array([0, 255, 127]),
      );
    }
    expect(new Set(requests).size).toBe(requests.length);
    expect(records[0]).toEqual({
      url: '/private/pjsk/assets/' + program.sourceHash + '.asset',
      sourceUrl: recipe.scenarioUrl,
      sha256: program.sourceHash,
      bytes: Number(store.get(files[0])!.headers.get('Content-Length')),
    });
    const downloaded = records.filter(
      (file: { sourceUrl?: string }) => file.sourceUrl,
    );
    const bytes = downloaded.reduce(
      (sum: number, file: { bytes: number }) => sum + file.bytes,
      0,
    );
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filesDone: downloaded.length,
        bytes,
        total: bytes,
      }),
    );
  });

  it('retries a dropped shared movie request and counts only its successful write', async () => {
    const { episode, recipe, scenario, cache, store } = await liveFixture();
    const source = {
      ...scenario,
      SpecialEffectData: Array(3).fill({ EffectType: 19, StringVal: 'intro' }),
    };
    let attempts = 0;
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input) === recipe.scenarioUrl) return Response.json(source);
      if (String(input).endsWith('.mp4')) {
        if (++attempts === 1) throw new TypeError('Connection lost');
        return new Response('movie');
      }
      return Response.json([]);
    };
    const progress = vi.fn();
    await downloadDynamicPjskChapter(
      episode,
      cache,
      new AbortController().signal,
      progress,
      { fetchImpl },
    );
    const program = await store.get(recipe.programUrl)!.json();
    expect(attempts).toBe(2);
    expect(await store.get(program.media.movies.intro)!.text()).toBe('movie');
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ filesDone: 2 }),
    );
  });

  it('propagates scenario cancellation without writing a partial file', async () => {
    const { episode, cache, store } = await liveFixture();
    const controller = new AbortController();
    const fetchImpl: typeof fetch = async (_, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('Missing abort signal');
    };
    await expect(
      downloadDynamicPjskChapter(episode, cache, controller.signal, () => {}, {
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.size).toBe(0);
  });

  it('enforces strict mode by default in compilePjskEpisode while allowing tolerant degradation when opted in', () => {
    const raw = {
      ScenarioId: 'test_tolerant_01',
      FirstBackground: '',
      FirstBgm: '',
      FirstLayout: [],
      AppearCharacters: [],
      Snippets: [
        { Action: 6, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 0 },
        { Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 },
      ],
      TalkData: [
        {
          Body: 'Still readable!',
          WindowDisplayName: 'Miku',
          Voices: [
            { Character2dId: 1, VoiceId: 'v1', Volume: 1 },
            { Character2dId: 2, VoiceId: 'v2', Volume: 1 },
          ],
          Motions: [],
        },
      ],
      LayoutData: [],
      SpecialEffectData: [{ EffectType: 999, StringVal: 'new_effect' }],
      SoundData: [],
    };
    const decoded = decodeScenario(raw, 'test_tolerant_01');
    const pkg = {
      entry: {
        id: 'pjsk-test-1',
        title: 'Test',
        region: 'cn',
        scenarioId: 'test_tolerant_01',
      },
      scenario: decoded,
      report: { sourceIdentity: { sourceSha256: '0'.repeat(64) } },
    };
    const media = {
      region: 'jp',
      backgrounds: {},
      music: {},
      voices: {},
      sounds: {},
      models: {},
      files: [],
    };

    // Strict (default) throws
    expect(() => compilePjskEpisode(pkg, media)).toThrow();

    // Tolerant compiles cleanly with diagnostics
    const compiled = compilePjskEpisode(pkg, media, { tolerant: true });
    expect(compiled.steps[0].text).toBe('Still readable!');
    expect(compiled.diagnostics?.length).toBeGreaterThanOrEqual(2);
    expect(compiled.diagnostics?.some((d) => d.code === 'unknown-effect')).toBe(
      true,
    );
    expect(
      compiled.diagnostics?.some((d) => d.code === 'overlapping-voices'),
    ).toBe(true);
  });
});
