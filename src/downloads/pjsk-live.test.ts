import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  diffPjskCatalog,
  downloadDynamicPjskChapter,
  syncPjskLiveCatalog,
} from './pjsk-live';
import {
  getDynamicRecipe,
  getUserCatalogSnapshot,
  resetUserCatalogForTests,
} from './user-catalog';
import { compilePjskEpisode } from '../../scripts/pjsk-program.mjs';
import { decodeScenario } from '../../scripts/pjsk-scenario-core.mjs';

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

describe('PJSK Live Sync, Dynamic Importer & Tolerant Compiler', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    await resetUserCatalogForTests();
  });

  afterEach(async () => {
    await resetUserCatalogForTests();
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

  it('syncs PJSK live catalog and dynamically imports & compiles a discovered chapter in tolerant mode', async () => {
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

    const mockFetch = vi.fn(async (url: string) => {
      const handler = routes[url];
      if (!handler) return new Response('Not Found', { status: 404 });
      return typeof handler === 'function' ? handler() : handler;
    });

    const syncResult = await syncPjskLiveCatalog({
      region: 'cn',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(syncResult.discoveredEpisodes).toBe(1);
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
      { fetchImpl: mockFetch as unknown as typeof fetch },
    );

    const recipe = getDynamicRecipe(episode.id)!;
    expect(recipe.kind).toBe('pjsk-live');
    if (recipe.kind === 'pjsk-live') {
      expect(installedFiles).toContain(recipe.programUrl);
      expect(installedFiles).toContain(recipe.textUrl);
      const program = await store.get(recipe.programUrl)!.json();
      const text = await store.get(recipe.textUrl)!.json();
      expect(text.format).toBe('pjsk-text-v1');
      expect(text.nodes[0].text.en).toBe('Welcome to the live concert!');
      // Unknown effect 999 & missing optional voice degraded gracefully with diagnostics!
      expect(
        program.diagnostics.some((d: any) => d.code === 'unknown-effect'),
      ).toBe(true);
      expect(
        program.diagnostics.some((d: any) => d.code === 'missing-voice'),
      ).toBe(true);
    }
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
