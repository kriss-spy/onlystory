import { afterEach, expect, it, vi } from 'vitest';
import { diffPjskCatalog, downloadDynamicPjskChapter } from './pjsk-live';
import { sharePendingPjskRequest } from './pjsk-pending';
import { resetUserCatalogForTests, upsertUserCatalog } from './user-catalog';

const region = { region: 'cn', mediaRegion: 'jp' } as const;

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, ready };
}

it('shares only matching pending URLs, regions and fetch providers', async () => {
  const load = vi.fn(async () => ({}));
  const read = sharePendingPjskRequest(load);
  const signal = new AbortController().signal;
  const request = () => read(region, 'a', fetch, signal);
  const results = await Promise.all([
    request(),
    request(),
    read(region, 'b', fetch, signal),
    read({ ...region, region: 'en' }, 'a', fetch, signal),
    read({ ...region, mediaRegion: 'cn' }, 'a', fetch, signal),
    read(region, 'a', fetch.bind(globalThis), signal),
  ]);
  expect(results[0]).toBe(results[1]);
  expect(new Set(results).size).toBe(5);
  expect(await request()).not.toBe(results[0]);
  expect(load).toHaveBeenCalledTimes(6);
});

it('evicts on the last abort even when a late completion races a retry', async () => {
  const old = gate();
  const retry = gate();
  const signals: AbortSignal[] = [];
  const read = sharePendingPjskRequest(async (_, __, signal) => {
    const attempt = signals.push(signal);
    await (attempt === 1 ? old : retry).ready;
    return attempt;
  });
  const first = new AbortController();
  const second = new AbortController();
  const request = (signal = new AbortController().signal) =>
    read(region, 'model', fetch, signal);
  const canceled = Promise.allSettled([
    request(first.signal),
    request(second.signal),
  ]);
  await Promise.resolve();
  first.abort();
  expect(signals[0].aborted).toBe(false);
  second.abort();
  expect(signals[0].aborted).toBe(true);
  const replacement = request();
  old.open();
  expect(await canceled).toMatchObject([
    { status: 'rejected', reason: first.signal.reason },
    { status: 'rejected', reason: second.signal.reason },
  ]);
  await expect(request(first.signal)).rejects.toBe(first.signal.reason);
  const joined = request();
  retry.open();
  expect(await Promise.all([replacement, joined])).toEqual([2, 2]);
  expect(signals).toHaveLength(2);
});

afterEach(resetUserCatalogForTests);

const modelList = () =>
  Response.json([
    { modelBase: 'shared', modelPath: 'test', modelFile: 'model3.json' },
  ]);

async function chapters(
  model: (signal: AbortSignal) => Promise<Response>,
  index = modelList,
) {
  const diff = diffPjskCatalog({
    ...region,
    existingIds: new Set(),
    eventsRows: [{ id: 1, name: 'Test', assetbundleName: 'test', startAt: 0 }],
    eventStoriesRows: [
      {
        eventId: 1,
        assetbundleName: 'test',
        eventStoryEpisodes: [1, 2].map((id) => ({
          id,
          episodeNo: id,
          title: 'Test',
          scenarioId: 'test_' + id,
        })),
      },
    ],
  });
  await upsertUserCatalog(diff);
  const indexes = gate();
  let resolving = 0;
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith('.asset'))
      return Response.json({
        ScenarioId: url.split('/').at(-1)!.split('.')[0],
        FirstLayout: [{ Character2dId: 1, CostumeType: 'shared' }],
        AppearCharacters: [],
        LayoutData: [],
        SoundData: [],
        SpecialEffectData: [],
        Snippets: [
          { Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 },
        ],
        TalkData: [
          { Body: url, WindowDisplayName: 'Test', Voices: [], Motions: [] },
        ],
      });
    await indexes.ready;
    if (url.endsWith('model_list.json')) return index();
    if (url.endsWith('/model3.json')) return model(init!.signal!);
    return Response.json([]);
  };
  function start(i: number) {
    const controller = new AbortController();
    const store = new Map<string, Response>();
    const cache = {
      put: async (key: string, response: Response) => {
        store.set(key, response);
      },
      match: async (key: string) => store.get(key)?.clone(),
    } as unknown as Cache;
    const progress = vi.fn();
    const episode = diff.episodes[i];
    const task = downloadDynamicPjskChapter(
      episode,
      cache,
      controller.signal,
      (state) => {
        progress(state);
        if (
          state.message === 'Resolving scene assets and models' &&
          ++resolving === 2
        )
          indexes.open();
      },
      { fetchImpl },
    );
    return {
      task,
      controller,
      store,
      progress,
      recipe: diff.recipes[episode.id],
    };
  }
  return { start, requests };
}

const settings = () => Response.json({ FileReferences: { Textures: [] } });

it('shares indexes and models but accounts for every file in each cache', async () => {
  const { start, requests } = await chapters(async () => settings());
  const imports = [start(0), start(1)];
  for (const { task, store, progress, recipe } of imports) {
    expect(new Set(await task)).toEqual(new Set(store.keys()));
    const { media } = await store.get(recipe.programUrl)!.json();
    expect(store.has(media.models.shared.url)).toBe(true);
    const files = media.files.filter(
      (file: { sourceUrl?: string }) => file.sourceUrl,
    );
    const bytes = files.reduce(
      (sum: number, file: { bytes: number }) => sum + file.bytes,
      0,
    );
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ filesDone: 3, bytes, total: bytes }),
    );
  }
  expect(requests.filter((url) => url.endsWith('.asset'))).toHaveLength(2);
  for (const suffix of [
    'character2ds.json',
    'model_list.json',
    '/model3.json',
  ]) {
    expect(requests.filter((url) => url.endsWith(suffix))).toHaveLength(1);
  }
});

it('lets a chapter cancel during a model transfer without canceling its peer', async () => {
  const started = gate();
  const finish = gate();
  const { start, requests } = await chapters(async (signal) => {
    started.open();
    await finish.ready;
    signal.throwIfAborted();
    return settings();
  });
  const a = start(0);
  const b = start(1);
  await started.ready;
  a.controller.abort();
  await expect(a.task).rejects.toBe(a.controller.signal.reason);
  expect(a.store.size).toBe(1);
  finish.open();
  await b.task;
  expect(
    (await b.store.get(b.recipe.programUrl)!.json()).media.models.shared,
  ).toBeDefined();
  expect(requests.filter((url) => url.endsWith('/model3.json'))).toHaveLength(
    1,
  );
});

it.each(['broken index', 'partial response', 'dropped body'])(
  'discards a shared failure and retries on a later import (%s)',
  async (failure) => {
    let attempts = 0;
    const { start } = await chapters(
      async () => {
        if (failure === 'broken index' || ++attempts > 1) return settings();
        if (failure === 'partial response')
          return new Response(await settings().text(), { status: 206 });
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([123]));
            },
            pull(controller) {
              controller.error(new TypeError('Connection lost'));
            },
          }),
        );
      },
      failure === 'broken index'
        ? () => {
            if (++attempts === 1) return new Response('[');
            return modelList();
          }
        : undefined,
    );
    for (const { task, store, progress, recipe } of [start(0), start(1)]) {
      await task;
      expect(store.size).toBe(3);
      expect((await store.get(recipe.programUrl)!.json()).media.models).toEqual(
        {},
      );
      expect(progress).toHaveBeenLastCalledWith(
        expect.objectContaining({ filesDone: 1 }),
      );
    }
    const retry = start(0);
    await retry.task;
    expect(
      (await retry.store.get(retry.recipe.programUrl)!.json()).media.models
        .shared,
    ).toBeDefined();
    expect(attempts).toBe(2);
  },
);
