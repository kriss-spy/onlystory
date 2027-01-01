import { openMediaCache } from './media-cache.mjs';
import imported from './generated/gfl2-opening.json';
import eventImport from './generated/gfl2-event.json';
import ilionImport from './generated/gfl2-ilion.json';
import ilionScenes from './generated/gfl2-ilion-scenes.json';
import sceneImport from './generated/gfl2-scenes.json';
import packageImport from './generated/gfl2-packages.json';
import { baCollectionId, withBaTitles } from './ba-search';
import { russianPack } from './downloads/ba/russian';
import { unpackBaCatalog, type BaCatalog } from './ba-catalog-assets';
import baImport from './generated/ba-stories.json';
import { reconcileLiveAudio } from './playback/ba/live-media';
import { decodeBaChapter } from './playback/ba/text';
import { decodeTextSection } from './playback/gfl2/text';
import { decodePjskText } from './playback/pjsk/text';
import type { FullEvent } from './playback/gfl2/text';
import { episodes as examples } from './fixtures';
import type { AppData, Episode, ReadingSave } from './model';
import type { Opening } from './playback/gfl2/types';
import { eventIdFor, groupStoryEvents } from './catalog';
import { gameArtwork } from './covers';
import { decodeGfl1Story } from './playback/gfl1/story';
import pjskDownloadRecipe from './downloads/pjsk-mmj-01-01.json';
import { pjskDownloads, pjskDownloadById } from './downloads/pjsk-catalog';
import { readPjskRevision } from './downloads/pjsk-playback-files';
import pjskTitles from './pjsk-localized-titles.json';
import {
  getDynamicRecipe,
  hydrateUserCatalog,
  getUserCatalogRevision,
  getUserCatalogSnapshot,
  mergeEpisodesWithUserCatalog,
} from './downloads/user-catalog';
// New integrations remain optional in a clean checkout or restored GFL2 library.
const gfl1Imports = import.meta.glob('./generated/gfl1-catalog.json', {
  eager: true,
  import: 'default',
});
const gfl1Episodes = (Object.values(gfl1Imports)[0] ?? []) as Episode[];
export { games, gameById, backgroundUrl, stressEpisodes } from './fixtures';

const opening = imported as Opening | null;
const plain = (text: string) =>
  text
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:color|size|b|i|u|s|font|style)(?:=[^>]*)?>/gi, '')
    .replace(/\\n/g, '\n');
const openingEpisodes: Episode[] = opening
  ? [
      {
        id: 'gfl2-a33001-opening',
        game: 'gfl2',
        title: opening.title,
        story: '长梦初醒 · 开场片段',
        description:
          '12 段原文开场，原始 CG、音乐与音效。截至首次角色演出之前。',
        category: 'Event',
        order: 1,
        date: '2026-10-15',
        minutes: 4,
        availability: 'available',
        capabilities: [
          'Original Chinese text',
          'Original CGs',
          'BGM & sound effects',
        ],
        origin: 'game',
        collectionId: 'gfl2-opening-preview',
        preview: !!eventImport,
        textLocales: ['zh-CN'],
        completionLabel: '开场片段结束 · 后续角色演出尚未接入',
        assets: opening.importedFrom.files.map((file) => file.url),
        renderer: { id: 'gfl2-avg-excerpt', payload: opening },
        nodes: opening.steps.map((step, index) => ({
          id: `A33001:${step.source.row}`,
          kind: index === opening.steps.length - 1 ? 'end' : 'text',
          speaker: plain(step.speaker),
          text: { en: plain(step.text), 'zh-CN': plain(step.text) },
          scene: {
            background: 'platform',
            actors: [],
            window:
              step.window === 'AVGWindowFull'
                ? 'system'
                : step.window === 'AVGWindow'
                  ? 'dialogue'
                  : 'narration',
          },
          next: opening.steps[index + 1]
            ? `A33001:${opening.steps[index + 1].source.row}`
            : undefined,
          source: { ...step.source, index },
        })),
      },
    ]
  : [];

export const fullEvent = eventImport as FullEvent | null;
type SceneSections = Record<
  string,
  { url: string; bytes: number; unresolved: number }
>;
const scenesOf = (manifest: unknown): SceneSections =>
  (manifest as { sections?: SceneSections } | null)?.sections ?? {};
function eventEpisodes(
  event: FullEvent,
  sceneSections: SceneSections,
  collectionId: string,
  date: string,
): Episode[] {
  return event.sections.map((section, index) => ({
    id: section.id,
    game: 'gfl2',
    title: section.title,
    story: event.title,
    category: 'Event',
    order: section.order,
    description: `${section.textRows} 段原文 · ${sceneSections[section.id] ? '原始背景、Live2D 角色与音乐' : '文字模式 · 角色、场景与音频尚未还原'}${event.pendingChapters?.length ? ' · 后续篇章尚未开放' : ''}`,
    date,
    minutes: Math.max(1, Math.ceil(section.characters / 350)),
    availability: 'available',
    capabilities: [
      'Original Chinese text',
      'Resolved speakers',
      'Original script order',
      ...(sceneSections[section.id]
        ? ['Original backgrounds', 'Live2D characters', 'BGM & sound effects']
        : []),
    ],
    origin: 'game',
    textLocales: ['zh-CN'],
    completionLabel:
      index === event.sections.length - 1
        ? `${event.title} · ${event.pendingChapters?.length ? '已开放篇章阅读完毕' : '全文阅读完毕'}`
        : '本节阅读完毕',
    collectionId,
    collectionNotice: event.pendingChapters
      ?.map((chapter) => `${chapter.title}将于 ${chapter.releaseDate} 开放。`)
      .join(' '),
    chapter: section.chapter,
    placement: section.placement,
    readingMode: sceneSections[section.id] ? undefined : 'text',
    nextEpisodeId: event.sections[index + 1]?.id,
    entryNodeId: section.firstNode,
    sourceUrl: section.sourceUrl,
    content: {
      url: section.contentUrl,
      count: section.textRows,
      format: 'gfl2-text-v1',
      sceneUrl: sceneSections[section.id]?.url,
    },
    renderer: {
      id: sceneSections[section.id] ? 'gfl2-event' : 'text-only',
      payload: null,
    },
    nodes: [],
    assets: [
      section.contentUrl,
      section.sourceUrl,
      ...(sceneSections[section.id] ? [sceneSections[section.id].url] : []),
    ],
  }));
}
export const realEpisodes: Episode[] = [
  ...unpackBaCatalog(baImport as BaCatalog),
  ...(fullEvent
    ? eventEpisodes(
        fullEvent,
        scenesOf(sceneImport),
        'gfl2-activity33-text',
        '2026-09-01',
      )
    : openingEpisodes),
  ...(ilionImport
    ? eventEpisodes(
        ilionImport as FullEvent,
        scenesOf(ilionScenes),
        'gfl2-ilion',
        '2026-06-30',
      )
    : []),
  ...(
    packageImport as {
      event: FullEvent & { id: string; date: string; releaseDate?: string };
      scenes: unknown;
    }[]
  ).flatMap(({ event, scenes }) =>
    eventEpisodes(
      event,
      scenesOf(scenes),
      event.id,
      event.releaseDate ?? event.date,
    ),
  ),
  ...gfl1Episodes,
];

// Keep existing excerpt links, saves and bookmarks working. It is a separate
// presentation preview, not a duplicate chapter in the main event catalog.
export const episodes = [
  ...pjskDownloads.map((entry) => ({
    ...entry.episode,
    ...(pjskTitles as Record<string, Partial<Episode>>)[entry.episode.id],
  })),
  ...realEpisodes,
  ...(fullEvent ? openingEpisodes : []),
  ...examples,
];
export const builtInEpisodeIds = new Set(episodes.map((episode) => episode.id));

let cachedMergedRevision = -1;
let cachedRussian: ReturnType<typeof russianPack>;
let cachedMergedEpisodes: Episode[] = episodes;
let cachedMergedById = new Map(
  episodes.map((episode) => [episode.id, episode]),
);
let cachedMergedEvents = groupStoryEvents(episodes);

function syncMergedCatalog() {
  const rev = getUserCatalogRevision();
  const russian = russianPack();
  if (rev === cachedMergedRevision && russian === cachedRussian) return;
  cachedRussian = russian;
  cachedMergedRevision = rev;
  const userEpisodes = getUserCatalogSnapshot().episodes;
  cachedMergedEpisodes = mergeEpisodesWithUserCatalog(
    episodes,
    userEpisodes.map(withBaTitles),
  );
  if (russian) {
    cachedMergedEpisodes = cachedMergedEpisodes.map((episode) =>
      episode.game === 'ba'
        ? russian.catalog(episode, baCollectionId([episode]))
        : episode,
    );
  }
  cachedMergedById = new Map(
    cachedMergedEpisodes.map((episode) => [episode.id, episode]),
  );
  cachedMergedEvents = groupStoryEvents(cachedMergedEpisodes);
}

export const allEpisodes = (): Episode[] => {
  syncMergedCatalog();
  return cachedMergedEpisodes;
};
export const episodeById = (id: string | undefined) => {
  if (!id) return undefined;
  syncMergedCatalog();
  return cachedMergedById.get(id);
};

export function recentLibrarySaves(
  saves: AppData['saves'],
  available: Episode[],
) {
  if (!available.length) return [];
  const sorted = Object.values(saves).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  if (!sorted.length) return [];

  const availableIds = new Set(available.map((episode) => episode.id));
  const recent: { save: ReadingSave; episode: Episode }[] = [];
  for (const save of sorted) {
    if (!availableIds.has(save.episodeId)) continue;
    const episode = episodeById(save.episodeId);
    if (episode?.origin !== 'game' || episode.preview) continue;
    recent.push({ save, episode });
    if (recent.length === 3) break;
  }
  return recent;
}

export const storyEvents = groupStoryEvents(episodes);
export const allStoryEvents = () => {
  syncMergedCatalog();
  return cachedMergedEvents;
};
export const eventById = (game: string | undefined, id: string | undefined) => {
  if (!game || !id) return undefined;
  syncMergedCatalog();
  return cachedMergedEvents.find(
    (event) => event.game === game && event.id === id,
  );
};
export const eventForEpisode = (episode: Episode) =>
  eventById(episode.game, eventIdFor(episode)) ??
  groupStoryEvents([episode])[0];

// Bulk installs use the reader's loader too. Keep only recent decodes, while
// pending loads stay shareable regardless of how many other chapters finish.
const decodedEpisodeLimit = 8;
const loading = new Map<string, Promise<Episode>>();
const loaded = new Map<string, Promise<Episode>>();
export function loadEpisode(
  episode: Episode,
  refresh = false,
): Promise<Episode> {
  if (!episode.content) return Promise.resolve(episode);
  const url = episode.content.url;
  const key = `${episode.id}:${episode.content.format}:${episode.content.count}:${episode.entryNodeId}:${url}:${episode.textLocales?.join()}:${episode.russianPackVersion ?? ''}`;
  if (refresh) loaded.delete(key);
  else {
    const pending = loading.get(key);
    if (pending) return pending;
    const recent = loaded.get(key);
    if (recent) {
      loaded.delete(key);
      loaded.set(key, recent);
      return recent;
    }
  }
  const result = (async () => {
    const cache =
      'caches' in window ? await openMediaCache().catch(() => null) : null;
    const revision =
      cache && episode.content?.format === 'pjsk-text-v1'
        ? await readPjskRevision(cache, url)
        : undefined;
    const cachedText = await cache?.match(revision?.text ?? url);
    // A download can have a local media revision or predate a catalog refresh.
    const previous =
      episode.id === pjskDownloadRecipe.entry.id
        ? {
            text: pjskDownloadRecipe.text.url,
            program: pjskDownloadRecipe.program.url,
          }
        : pjskDownloadById.get(episode.id)?.previous;
    const previousText =
      !cachedText && previous ? await cache?.match(previous.text) : undefined;
    const response = previousText ?? cachedText ?? (await fetch(url));
    const pair = previousText ? previous : cachedText ? revision : undefined;
    const textEpisode = pair
      ? {
          ...episode,
          assets: episode.assets.map((path) =>
            path === url ? pair.text : path,
          ),
          content: { ...episode.content!, url: pair.text },
        }
      : episode;
    if (
      !response.ok ||
      response.headers.get('content-type')?.includes('text/html')
    )
      throw new Error(
        'This chapter text is unavailable. Download it while connected, or retry.',
      );
    const input = await response.json();
    if (episode.content?.format === 'gfl1-story-v1')
      return decodeGfl1Story(input, episode);
    if (episode.content?.format === 'ba-text-v1') {
      const chapter = decodeBaChapter(input, episode);
      // Apply the optional translation to the decoded copy only. Never change
      // verified downloads, and fall back if a new JP revision is unfamiliar.
      async function applyRussian(
        program?: import('./playback/ba/types').BaProgram,
      ) {
        if (!episode.textLocales?.includes('ru')) return;
        const ok = await russianPack()
          ?.apply(chapter, program)
          .catch(() => false);
        const original =
          chapter.textLocales?.filter((locale) => locale !== 'ru') ?? [];
        chapter.textLocales = ok ? [...original, 'ru'] : original;
      }
      if (!episode.content.sceneUrl) {
        await applyRussian();
        return chapter;
      }
      const response =
        (await cache?.match(episode.content.sceneUrl)) ??
        (await fetch(episode.content.sceneUrl));
      if (
        !response.ok ||
        response.headers.get('content-type')?.includes('text/html')
      )
        throw new Error(
          'The BA scene is unavailable. Download it while connected, or retry.',
        );
      const program =
        (await response.json()) as import('./playback/ba/types').BaProgram;
      const isDynamicBa =
        episode.userDiscovered ||
        episode.acquisition === 'ba-live-v1' ||
        !!episode.dynamicSource;
      if (
        program.version !== 1 ||
        program.id !== episode.id ||
        !Array.isArray(program.steps) ||
        program.steps.length !== chapter.nodes.length ||
        program.steps.some((s, i) => s.id !== chapter.nodes[i].id) ||
        !Array.isArray(program.assets?.files) ||
        (!isDynamicBa && !program.assets.files.length) ||
        program.assets.files.some(
          (f) =>
            typeof f.url !== 'string' ||
            !/^\/private\/ba-(?:jp|gl|live)\/(?:\d+|shared)\/media\/[^?#%]+$/.test(
              f.url,
            ) ||
            f.url.split('/').some((part) => part === '.' || part === '..') ||
            !Number.isSafeInteger(f.bytes) ||
            f.bytes < 0 ||
            !/^[a-f0-9]{64}$/.test(f.sha256) ||
            (!isDynamicBa && !episode.assets.includes(f.url)),
        )
      )
        throw new Error(
          'The BA scene does not match this chapter. Reimport the source data.',
        );
      if (isDynamicBa) {
        const translations = ['en', 'zh-CN'] as const;
        const missing = translations.filter(
          (locale) =>
            episode.textLocales?.includes(locale) &&
            !program.rowLocales?.[locale],
        );
        if (missing.length) {
          let recipe = getDynamicRecipe(episode.id);
          if (!recipe || !('cachedSource' in recipe) || !recipe.cachedSource) {
            await hydrateUserCatalog().catch(() => undefined);
            recipe = getDynamicRecipe(episode.id);
          }
          // Missing local catalog data or an uncached importer must not
          // prevent reading the chapter files that are already on disk.
          if (recipe) {
            const importer = await import('./downloads/ba/live-english').catch(
              () => undefined,
            );
            for (const locale of missing)
              importer?.restoreLiveTranslation(
                chapter,
                program,
                recipe,
                locale,
              );
          }
        }
        // A failed overlay must not hide any translation already installed.
        chapter.textLocales = [
          'ja',
          ...translations.filter((locale) => program.rowLocales?.[locale]),
        ];
        // Older live imports kept failed transfers in the playback maps.
        const available = reconcileLiveAudio(program.assets);
        for (const node of chapter.nodes)
          if (node.voice && !available.has(node.voice)) delete node.voice;
      }
      await applyRussian(program);
      return {
        ...chapter,
        renderer: { id: 'ba-scene', payload: program },
        ...(isDynamicBa
          ? {
              assets: [
                ...new Set([
                  ...chapter.assets,
                  ...program.assets.files.map((file) => file.url),
                ]),
              ],
            }
          : {}),
      };
    }
    if (
      episode.content?.format !== 'gfl2-text-v1' &&
      episode.content?.format !== 'pjsk-text-v1'
    )
      throw new Error('This chapter format is unavailable.');
    const decoded =
      episode.content.format === 'pjsk-text-v1'
        ? decodePjskText(input, textEpisode)
        : decodeTextSection(input, episode);
    if (!episode.content?.sceneUrl) {
      if (pair && (await cache?.match(pair.program)))
        return {
          ...decoded,
          renderer: {
            id: 'pjsk',
            payload: { url: pair.program },
          },
        };
      return decoded;
    }
    const sceneResponse =
      (await cache?.match(episode.content.sceneUrl)) ??
      (await fetch(episode.content.sceneUrl));
    if (
      !sceneResponse.ok ||
      sceneResponse.headers.get('content-type')?.includes('text/html')
    )
      throw new Error(
        'This chapter scene is unavailable. Retry while connected.',
      );
    const program =
      (await sceneResponse.json()) as import('./playback/gfl2/event-types').EventProgram;
    if (
      program.version !== 1 ||
      program.id !== episode.id ||
      program.steps.length !== decoded.nodes.length ||
      program.steps.some((step, index) => step.id !== decoded.nodes[index].id)
    )
      throw new Error(
        'The scene does not match this chapter. Reimport the original scripts.',
      );
    return {
      ...decoded,
      nodes: decoded.nodes.map((node) =>
        node.kind === 'video'
          ? {
              ...node,
              video: program.videos?.[node.video ?? '']?.url,
              movieStreams: program.videos?.[node.video ?? '']?.streams,
              videoSubtitles: program.videos?.[node.video ?? '']?.subtitles,
              videoVoices: program.videos?.[node.video ?? '']?.voices,
              femaleVideo: program.videos?.[node.video ?? '']?.female,
            }
          : node,
      ),
      renderer: { id: 'gfl2-event', payload: program },
      assets: [
        ...new Set([
          ...decoded.assets,
          ...program.files.map((file) => file.url),
        ]),
      ],
    };
  })();
  loading.set(key, result);
  // A refresh may have replaced this request before it settled.
  void result.then(
    () => {
      if (loading.get(key) !== result) return;
      loading.delete(key);
      loaded.set(key, result);
      if (loaded.size > decodedEpisodeLimit)
        loaded.delete(loaded.keys().next().value!);
    },
    () => {
      if (loading.get(key) === result) loading.delete(key);
    },
  );
  return result;
}

export const gameCover = (game: string) => gameArtwork(game)?.url;
