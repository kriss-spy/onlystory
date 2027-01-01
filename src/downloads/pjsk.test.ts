import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadPjskChapter,
  compileChapter,
  recipe,
  verifyPjskFile,
  PJSK_MAX_CONCURRENT_CHAPTERS,
  PJSK_MAX_CONCURRENT_FILES,
  PJSK_PER_HOST_CONCURRENCY,
} from './pjsk';
import {
  clearPjskVerifiedIndex,
  hydratePjskVerifiedIndex,
  isCachedPjskFileValid,
  recordVerifiedPjskFile,
  flushPjskVerifiedIndex,
} from './pjsk-verified-index';
import type { Episode } from '../model';
import { PjskSourceChangedError, type PjskRecipe } from './pjsk-recipe';
import { createHash } from 'node:crypto';

function emptyCache() {
  return {
    match: vi.fn(async () => undefined),
    put: vi.fn(async () => {}),
  } as unknown as Cache;
}
const episode = recipe.episode as Episode;
afterEach(() => vi.unstubAllGlobals());
describe('direct PJSK acquisition', () => {
  it('identifies a changed file when Android stops an oversized download', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('fetch', async () => {
      throw Object.assign(
        Error(
          'Network error (storage.sekai.best): Upstream response exceeds maximum allowed size.',
        ),
        { code: 'SOURCE_TOO_LARGE' },
      );
    });
    const cache = emptyCache();
    const job = downloadPjskChapter(
      episode,
      cache,
      new AbortController().signal,
      () => {},
      { maxConcurrentFiles: 1 },
    );
    await expect(job).rejects.toBeInstanceOf(PjskSourceChangedError);
    await expect(job).rejects.toThrow(
      recipe.scenario.sourceUrl.split('/').at(-1)!,
    );
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('retries blocked scenario, Live2D and audio transfers without re-fetching verified files or discovery indexes', async () => {
    const chapter = recipe as unknown as PjskRecipe;
    const original = { ...chapter };
    const digest = (bytes: Uint8Array) =>
      createHash('sha256').update(bytes).digest('hex');
    const source = {
      ScenarioId: chapter.entry.scenarioId,
      FirstBackground: '',
      FirstBgm: '',
      FirstLayout: [],
      AppearCharacters: [],
      Snippets: [
        { Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 },
      ],
      TalkData: [
        {
          Body: 'Fixture dialogue',
          WindowDisplayName: 'Speaker',
          Voices: [],
          Motions: [],
        },
      ],
      LayoutData: [],
      SpecialEffectData: [],
      SoundData: [],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(source));
    const discovery = chapter.media.files.find((file) =>
      file.sourceUrl?.endsWith('/live2d/model_list.json'),
    )!;
    const assets = ['moc3', 'mp3'].map((ext) => {
      const sourceUrl = chapter.media.files.find((file) =>
        file.sourceUrl?.endsWith('.' + ext),
      )!.sourceUrl!;
      const data = new TextEncoder().encode('Fixture ' + ext);
      const sha256 = digest(data);
      return {
        data,
        file: {
          sourceUrl,
          url: `/private/pjsk/assets/${sha256}.${ext}`,
          bytes: data.length,
          sha256,
        },
      };
    });
    const contents = new Map<string, Response>();
    const cache = {
      match: async (url: string) => contents.get(url)?.clone(),
      put: async (url: string, response: Response) => {
        contents.set(url, response);
      },
    } as unknown as Cache;
    const sources = [
      chapter.scenario.sourceUrl!,
      ...assets.map(({ file }) => file.sourceUrl),
    ];
    let blocked = 0;
    const fetcher = vi.fn(async (url: string) => {
      if (url === sources[blocked]) {
        if (blocked === 0) throw new TypeError('Connection timed out');
        if (blocked === 1) return new Response(null, { status: 503 });
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('Connection lost'));
            },
          }),
        );
      }
      return new Response(
        assets.find(({ file }) => file.sourceUrl === url)?.data ?? bytes,
      );
    });
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('navigator', {});
    try {
      Object.assign(chapter, {
        scenario: {
          ...chapter.scenario,
          bytes: bytes.length,
          sha256: digest(bytes),
          url: `/private/pjsk/assets/${digest(bytes)}.asset`,
        },
        media: {
          region: 'cn',
          backgrounds: {},
          music: {},
          voices: {},
          sounds: {},
          models: {},
          files: [discovery, ...assets.map(({ file }) => file)],
        },
        models: [],
      });
      const generated = compileChapter(source, chapter);
      chapter.program = {
        url: `/private/pjsk/assets/${digest(new TextEncoder().encode(JSON.stringify(generated.program)))}.json`,
      };
      chapter.text = {
        url: `/private/pjsk/assets/${digest(new TextEncoder().encode(JSON.stringify(generated.text)))}.json`,
      };
      const progress = vi.fn();
      const attempt = () =>
        downloadPjskChapter(
          episode,
          cache,
          new AbortController().signal,
          progress,
          { maxConcurrentFiles: 1 },
        );
      for (const reason of [
        'Connection timed out',
        'HTTP 503',
        'Connection lost',
      ]) {
        await expect(attempt()).rejects.toThrow(
          `Network error (storage.sekai.best): ${reason}`,
        );
        expect(contents.size).toBe(blocked);
        blocked++;
      }
      const installed = await attempt();
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
        sources.flatMap((source) => [source, source]),
      );
      expect(installed).not.toContain(discovery.url);
      expect(installed).toContain(chapter.scenario.url);
      expect(installed).toContain(chapter.program.url);
      expect(installed).toContain(chapter.text.url);
      expect(chapter.media.files).toContain(discovery);
      expect(progress).toHaveBeenLastCalledWith(
        expect.objectContaining({
          filesDone: sources.length,
          filesTotal: sources.length,
          bytes: bytes.length + assets[0].data.length + assets[1].data.length,
          total: bytes.length + assets[0].data.length + assets[1].data.length,
        }),
      );
    } finally {
      Object.assign(chapter, original);
    }
  });
  it('verifies deferred voice bytes against the pinned upstream checksum', async () => {
    const file = {
      url: '/private/pjsk/remote/voice.mp3',
      sha256: null,
      bytes: 3,
      md5: '900150983cd24fb0d6963f7d28e17f72',
    };
    expect(await verifyPjskFile(new TextEncoder().encode('abc'), file)).toBe(
      true,
    );
    expect(await verifyPjskFile(new TextEncoder().encode('abd'), file)).toBe(
      false,
    );
    expect(await verifyPjskFile(new TextEncoder().encode('ab'), file)).toBe(
      false,
    );
  });
  it('can cancel a queued chapter without canceling active downloads', async () => {
    vi.stubGlobal('navigator', {});
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal!.addEventListener(
            'abort',
            () => reject(init.signal!.reason),
            { once: true },
          ),
        ),
    );
    vi.stubGlobal('fetch', fetcher);
    const activeControllers = Array.from(
      { length: PJSK_MAX_CONCURRENT_CHAPTERS },
      () => new AbortController(),
    );
    // With the import indexes excluded, these chapters use just one host.
    const maximum = Math.min(
      PJSK_MAX_CONCURRENT_FILES,
      PJSK_PER_HOST_CONCURRENCY,
    );
    const queued = new AbortController();
    const activeJobs = activeControllers.map((controller) =>
      downloadPjskChapter(episode, emptyCache(), controller.signal, () => {}),
    );
    const activeRejections = activeJobs.map((job) =>
      expect(job).rejects.toMatchObject({ name: 'AbortError' }),
    );
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(maximum));
      const queuedProgress = vi.fn();
      const extra = downloadPjskChapter(
        episode,
        emptyCache(),
        queued.signal,
        queuedProgress,
      );
      const extraRejected = expect(extra).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(queuedProgress).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Queued for download' }),
      );
      queued.abort();
      await extraRejected;
      expect(fetcher).toHaveBeenCalledTimes(maximum);
      expect(activeControllers.every((c) => !c.signal.aborted)).toBe(true);
    } finally {
      for (const controller of activeControllers) controller.abort();
      await Promise.all(activeRejections);
    }
  });
  it('checks available storage before requesting source files', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: 100, usage: 90 }) },
    });
    await expect(
      downloadPjskChapter(
        episode,
        emptyCache(),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('Not enough browser storage');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not cache files that fail the pinned checksum', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (url: string) =>
          new Response(
            new Uint8Array(
              [recipe.scenario, ...recipe.media.files].find(
                (f) => f.sourceUrl === url,
              )!.bytes,
            ),
          ),
      ),
    );
    const cache = emptyCache();
    await expect(
      downloadPjskChapter(
        episode,
        cache,
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('checksum');
    expect(cache.put).not.toHaveBeenCalled();
  });
  it('aborts before fetching or publishing a prepared chapter', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController();
    controller.abort();
    const cache = emptyCache();
    await expect(
      downloadPjskChapter(episode, cache, controller.signal, () => {}),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });
  it('cancels active requests without caching partial files', async () => {
    vi.stubGlobal('navigator', {});
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener(
            'abort',
            () => reject(init.signal!.reason),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController();
    const cache = emptyCache();
    const job = downloadPjskChapter(
      episode,
      cache,
      controller.signal,
      () => {},
    );
    const rejected = expect(job).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await vi.waitFor(() => {
        expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(
          PJSK_PER_HOST_CONCURRENCY,
        );
        expect(fetcher.mock.calls.length).toBeLessThanOrEqual(
          PJSK_MAX_CONCURRENT_FILES,
        );
      });
    } finally {
      controller.abort();
      await rejected;
    }
    expect(cache.put).not.toHaveBeenCalled();
  });
  it('starts a fresh transfer before a canceled native request settles and preserves local disk failures', async () => {
    vi.stubGlobal('navigator', {});
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(pending)
      .mockRejectedValue(new Error('ENOSPC'));
    vi.stubGlobal('fetch', fetcher);
    const cache = emptyCache();
    const chapter = recipe as unknown as PjskRecipe;
    const media = chapter.media;
    const first = new AbortController();
    const attempt = (signal: AbortSignal) =>
      downloadPjskChapter(episode, cache, signal, () => {});
    try {
      chapter.media = { ...media, files: [] };
      const canceled = expect(attempt(first.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      first.abort();
      await canceled;
      await expect(attempt(new AbortController().signal)).rejects.toThrow(
        'PJSK download failed: ENOSPC',
      );
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      finish(new Response('late'));
      chapter.media = media;
    }
  });
  it('rejects unreviewed scripts before compilation', () => {
    expect(() => compileChapter({ ScenarioId: 'another-chapter' })).toThrow(
      'another chapter',
    );
  });
  it('skips re-reading and re-hashing cached files present in the trusted verified index', async () => {
    const bytes = new TextEncoder().encode('verified-pjsk-voice-payload');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = {
      url: `/private/pjsk/assets/${sha256}.mp3`,
      sourceUrl: 'https://storage.sekai.best/sekai-cn-assets/voice.mp3',
      bytes: bytes.length,
      sha256,
    };
    const arrayBufferSpy = vi.fn(async () => bytes.buffer.slice(0));
    const store = new Map<string, Response>();
    const putWithLength = (
      url: string,
      body: Uint8Array<ArrayBuffer>,
      length?: number,
    ) => {
      const response = new Response(body, {
        headers:
          length !== undefined ? { 'Content-Length': String(length) } : {},
      });
      store.set(url, response);
    };
    putWithLength(file.url, bytes, bytes.length);

    const cache = {
      match: async (url: string) => {
        const res = store.get(url);
        if (!res) return undefined;
        const cloned = res.clone();
        const orig = cloned.arrayBuffer.bind(cloned);
        cloned.arrayBuffer = async () => {
          await arrayBufferSpy();
          return orig();
        };
        return cloned;
      },
      put: async (url: string, response: Response) => {
        store.set(url, response);
      },
    } as unknown as Cache;

    const verifySpy = vi.fn(verifyPjskFile);

    // 1. Cold check (not yet in index): reads body, verifies hash, and records in index.
    expect(await isCachedPjskFileValid(cache, file, verifySpy)).toBe(true);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(arrayBufferSpy).toHaveBeenCalledTimes(1);

    // 2. Warm check (present in index + Content-Length matches): skips arrayBuffer & hash!
    expect(await isCachedPjskFileValid(cache, file, verifySpy)).toBe(true);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(arrayBufferSpy).toHaveBeenCalledTimes(1);

    // 3. Size mismatch in cached response triggers full re-verification and fails.
    putWithLength(file.url, new Uint8Array(bytes.length + 1), bytes.length + 1);
    expect(await isCachedPjskFileValid(cache, file, verifySpy)).toBe(false);
    expect(verifySpy).toHaveBeenCalledTimes(2);

    // 4. Cache miss returns false and clears index entry.
    store.delete(file.url);
    expect(await isCachedPjskFileValid(cache, file, verifySpy)).toBe(false);
  });
  it('persists verified index across cache sessions and falls back on missing Content-Length', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const bytes = new TextEncoder().encode('persisted-asset');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = {
      url: `/private/pjsk/assets/${sha256}.json`,
      sourceUrl: 'https://storage.sekai.best/sekai-cn-assets/asset.json',
      bytes: bytes.length,
      sha256,
    };
    const makeMediaCache = (withLength: boolean) =>
      ({
        match: async (url: string) =>
          url === file.url
            ? new Response(bytes, {
                headers: withLength
                  ? { 'Content-Length': String(bytes.length) }
                  : {},
              })
            : undefined,
      }) as unknown as Cache;

    const firstCache = makeMediaCache(true);
    recordVerifiedPjskFile(firstCache, file);
    await flushPjskVerifiedIndex(firstCache);

    // New Cache instance hydrates persisted index and skips verifyBytes.
    const secondCache = makeMediaCache(true);
    await hydratePjskVerifiedIndex(secondCache, [file]);
    const verifySpy = vi.fn(verifyPjskFile);
    expect(await isCachedPjskFileValid(secondCache, file, verifySpy)).toBe(
      true,
    );
    expect(verifySpy).not.toHaveBeenCalled();

    // Missing Content-Length header falls back to full verification.
    const noLengthCache = makeMediaCache(false);
    await hydratePjskVerifiedIndex(noLengthCache, [file]);
    expect(await isCachedPjskFileValid(noLengthCache, file, verifySpy)).toBe(
      true,
    );
    expect(verifySpy).toHaveBeenCalledTimes(1);

    await clearPjskVerifiedIndex(secondCache);
    await hydratePjskVerifiedIndex(secondCache, [file]);
    expect(await isCachedPjskFileValid(secondCache, file, verifySpy)).toBe(
      true,
    );
    expect(verifySpy).toHaveBeenCalledTimes(2);
  });
  it('deduplicates concurrent in-flight PJSK fetches across chapters and isolates cancellation', async () => {
    const chapter = recipe as unknown as PjskRecipe;
    const original = { ...chapter };
    const digest = (bytes: Uint8Array) =>
      createHash('sha256').update(bytes).digest('hex');
    const source = {
      ScenarioId: chapter.entry.scenarioId,
      FirstBackground: '',
      FirstBgm: '',
      FirstLayout: [],
      AppearCharacters: [],
      Snippets: [
        { Action: 1, ReferenceIndex: 0, Delay: 0, ProgressBehavior: 1 },
      ],
      TalkData: [
        {
          Body: 'Shared dialogue',
          WindowDisplayName: 'Speaker',
          Voices: [],
          Motions: [],
        },
      ],
      LayoutData: [],
      SpecialEffectData: [],
      SoundData: [],
    };
    const scenarioBytes = new TextEncoder().encode(JSON.stringify(source));
    const voiceBytes = new TextEncoder().encode('shared-voice-clip');
    const voiceHash = digest(voiceBytes);
    const voiceFile = {
      url: `/private/pjsk/assets/${voiceHash}.mp3`,
      sourceUrl: 'https://storage.sekai.best/sekai-cn-assets/shared-voice.mp3',
      bytes: voiceBytes.length,
      sha256: voiceHash,
    };

    const contents = new Map<string, Response>();
    const cache = {
      match: async (url: string) => contents.get(url)?.clone(),
      put: async (url: string, response: Response) => {
        contents.set(url, response.clone());
      },
    } as unknown as Cache;

    let releaseVoice!: () => void;
    const voiceGate = new Promise<void>((resolve) => {
      releaseVoice = resolve;
    });
    const fetchCounts = new Map<string, number>();
    const fetcher = vi.fn(async (url: string) => {
      fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
      if (url === voiceFile.sourceUrl) {
        await voiceGate;
        return new Response(voiceBytes);
      }
      return new Response(scenarioBytes);
    });
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('navigator', {});

    try {
      Object.assign(chapter, {
        scenario: {
          ...chapter.scenario,
          bytes: scenarioBytes.length,
          sha256: digest(scenarioBytes),
          url: `/private/pjsk/assets/${digest(scenarioBytes)}.asset`,
        },
        media: {
          region: 'cn',
          backgrounds: {},
          music: {},
          voices: {},
          sounds: {},
          models: {},
          files: [voiceFile],
        },
        models: [],
      });
      const generated = compileChapter(source, chapter);
      chapter.program = {
        url: `/private/pjsk/assets/${digest(new TextEncoder().encode(JSON.stringify(generated.program)))}.json`,
      };
      chapter.text = {
        url: `/private/pjsk/assets/${digest(new TextEncoder().encode(JSON.stringify(generated.text)))}.json`,
      };

      const firstAbort = new AbortController();
      const secondAbort = new AbortController();
      const first = downloadPjskChapter(
        episode,
        cache,
        firstAbort.signal,
        () => {},
      );
      const second = downloadPjskChapter(
        episode,
        cache,
        secondAbort.signal,
        () => {},
      );
      const firstRejected = expect(first).rejects.toMatchObject({
        name: 'AbortError',
      });

      await vi.waitFor(() =>
        expect(fetchCounts.get(voiceFile.sourceUrl)).toBe(1),
      );
      // Cancel first subscriber; shared fetch must continue for second chapter.
      firstAbort.abort();
      await firstRejected;

      releaseVoice();
      const installed = await second;
      expect(installed).toContain(voiceFile.url);
      expect(fetchCounts.get(voiceFile.sourceUrl)).toBe(1);
      expect(fetchCounts.get(chapter.scenario.sourceUrl!)).toBe(1);
    } finally {
      Object.assign(chapter, original);
    }
  });
  it('supports multi-host concurrency up to PJSK_MAX_CONCURRENT_FILES', async () => {
    const chapter = recipe as unknown as PjskRecipe;
    const original = { ...chapter };
    const digest = (bytes: Uint8Array) =>
      createHash('sha256').update(bytes).digest('hex');
    const makeFile = (host: string, idx: number) => {
      const body = new TextEncoder().encode(`payload-${host}-${idx}`);
      const sha256 = digest(body);
      return {
        url: `/private/pjsk/assets/${sha256}.mp3`,
        sourceUrl: `${host}/file-${idx}.mp3`,
        bytes: body.length,
        sha256,
        body,
      };
    };
    const hostA = Array.from({ length: 12 }, (_, i) =>
      makeFile('https://storage.sekai.best/sekai-cn-assets', i),
    );
    const hostB = Array.from({ length: 4 }, (_, i) =>
      makeFile('https://raw.githubusercontent.com/Sekai-World/assets', i),
    );
    const all = [...hostA, ...hostB];
    let inFlight = 0;
    let peak = 0;
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          init.signal!.addEventListener(
            'abort',
            () => {
              inFlight--;
              reject(init.signal!.reason);
            },
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('navigator', {});
    const controller = new AbortController();
    try {
      Object.assign(chapter, {
        scenario: all[0],
        media: { ...chapter.media, files: all.slice(1) },
        models: [],
      });
      const job = downloadPjskChapter(
        episode,
        emptyCache(),
        controller.signal,
        () => {},
      );
      const rejected = expect(job).rejects.toMatchObject({
        name: 'AbortError',
      });
      try {
        await vi.waitFor(() => expect(peak).toBe(PJSK_MAX_CONCURRENT_FILES));
      } finally {
        controller.abort();
        await rejected;
      }
    } finally {
      Object.assign(chapter, original);
    }
  });
});
