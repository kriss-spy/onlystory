import { openMediaCache } from '../media-cache.mjs';
import { StoryLimitations } from '../components/StoryLimitations';
import { canRepairBa } from '../downloads/ba/repair';
import { verifyBaReader } from '../downloads/ba/completeness';
import { downloadError, transferFraction } from '../download-status';
import { eventArtwork } from '../covers';
import { EventCover } from '../components/EventCover';
import {
  createRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { hasOnlineSource, isBaImport } from '../downloads/providers';
import { Gfl1Effects } from '../playback/gfl1/Gfl1Effects';
import { Gfl1Interaction } from '../playback/gfl1/Gfl1Interaction';
import type { Gfl1Program } from '../playback/gfl1/story';
import type { BaProgram } from '../playback/ba/types';
import { baVoiceKey, useImportedBaVoice } from '../playback/ba/imported-voices';
import { isBaScreenTextStep } from '../playback/ba/screen-text';
import { baReadingPreferences } from '../playback/ba/text';
import { dialoguePauses } from '../playback/ba/scene-text';
import type { CSSProperties, Dispatch, SetStateAction } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Command,
  Download,
  Eye,
  EyeOff,
  History,
  Maximize,
  PanelLeft,
  Pause,
  Play,
  RotateCcw,
  Save,
  Search,
  Settings2,
  SkipForward,
  Trash2,
  Volume2,
  Info,
  LoaderCircle,
} from 'lucide-react';
import {
  episodeById,
  eventForEpisode,
  gameById,
  loadEpisode,
} from '../content';
import {
  readerUrl,
  routeNames,
  routePosition,
  routeUrl,
  resolveGroup,
} from '../reading-routes';
import { eventUrl, nextStory, storySections } from '../catalog';
import {
  advance,
  canFastForward,
  isRead,
  markSeen,
  matchesRememberedFrame,
  nodeOf,
  passageUrl,
  restorePassage,
  resumeSave,
  rewind,
  startSave,
  passageText,
  playerNameText,
  localizedText,
  gamePreferences,
  readingTimeline,
} from '../model';
import type {
  StoryNode,
  Bookmark as SavedPoint,
  Fixture,
  Frame,
  ReadingSave,
  Scene,
} from '../model';
import { useLocalLibrary, useMediaUrl, useNarrow, useOnline } from '../hooks';
import { isInstalled, useStore } from '../store';
import { usePlaybackPreferences } from '../store';
import { useUi } from '../ui';
import type { ReaderCommand } from '../ui';
import { EmptyState, IconButton, Panel } from '../components/Primitives';
import { SceneHost } from '../components/SceneHost';
import { StoryProgress } from '../components/StoryProgress';
import { episodeTitle, localizedTitle } from '../localized-titles';
import { localeNames } from '../text-languages';
import { battleNotice } from '../battle-notices';
import { useI18n } from '../i18n';
import { createSceneMarkerSelector } from '../scene-markers';

type ReaderPanel = 'history' | 'chapters' | 'saves' | 'information';
type PlaybackControl = {
  autoTarget: React.RefObject<string | undefined>;
  skipping: boolean;
  setSkipping: Dispatch<SetStateAction<boolean>>;
};
const languageShortcuts = {
  en: 'English: E',
  ja: 'Japanese: J',
  'zh-CN': 'Chinese: C',
  ru: 'Russian: R',
};
const baModeLabels = {
  ru: { text: 'Russian · Text mode', scene: 'Russian · Original scenes' },
  ja: { text: 'Japanese · Text mode', scene: 'Japanese · Original scenes' },
  en: { text: 'English · Text mode', scene: 'English · Original scenes' },
  'zh-CN': { text: 'Chinese · Text mode', scene: 'Chinese · Original scenes' },
} as const;

export function ReaderRoute() {
  const { t } = useI18n();
  const { userCatalog } = useStore();
  void userCatalog;
  const [skipping, setSkipping] = useState(false);
  const autoTarget = useRef<string | undefined>(undefined);
  const { game, episode: id } = useParams();
  const episode = episodeById(id);
  if (!episode || episode.game !== game)
    return (
      <main className="page">
        <EmptyState
          title={t('Episode not found')}
          action={<Link to="/games">{t('Return to library')}</Link>}
        >
          {t('This link does not match an episode in your library.')}
        </EmptyState>
      </main>
    );
  return (
    <EpisodeReader
      key={
        episode.content?.format === 'ba-text-v1'
          ? episode.id +
            episode.content.url +
            episode.textLocales?.join() +
            (episode.russianPackVersion ?? '')
          : episode.id
      }
      episode={episode}
      skipping={skipping}
      autoTarget={autoTarget}
      setSkipping={setSkipping}
    />
  );
}

function EpisodeReader({
  episode,
  skipping,
  autoTarget,
  setSkipping,
}: {
  episode: NonNullable<ReturnType<typeof episodeById>>;
} & PlaybackControl) {
  const { t } = useI18n();
  const { data, setData, transfers, download, cancel } = useStore();
  const title = episodeTitle(
    episode,
    gamePreferences(data.preferences, episode.game).catalogLocale,
  );
  const localLibrary = useLocalLibrary();
  const location = useLocation();
  const route = routePosition(
    new URLSearchParams(location.search).get('route'),
    episode,
  );
  const back = route
    ? routeUrl(route.id, route.group)
    : typeof location.state?.from === 'string' &&
        location.state.from.startsWith(`/games/${episode.game}/`)
      ? location.state.from
      : eventUrl(eventForEpisode(episode));
  const ba = episode.content?.format === 'ba-text-v1';
  const installation = data.installations?.[episode.id];
  const files = ba ? installation?.files : undefined;
  const installed = data.installed[episode.id] === true;
  const acquired =
    episode.origin !== 'game' || localLibrary === true || installed;
  const transfer = transfers[episode.id];
  const busy = transfer?.status === 'downloading';
  const [loaded, setLoaded] = useState(episode.content ? null : episode);
  const [checked, setChecked] = useState<{
    chapter: typeof episode;
    warnings: string[];
  }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!episode.content || !acquired || (ba && (loaded || busy))) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setChecked(undefined);
    const record = (status: 'verified' | 'warning' | 'failed') => {
      if (!installed || !files || signal.aborted) return;
      setData((old) => {
        const current = old.installations?.[episode.id];
        if (current?.files !== files || current.baIntegrity === status)
          return old;
        return {
          ...old,
          installations: {
            ...old.installations,
            [episode.id]: { ...current, baIntegrity: status },
          },
        };
      });
    };
    void (async () => {
      const chapter = await loadEpisode(episode, ba || attempt > 0);
      signal.throwIfAborted();
      if (!ba) return setLoaded(chapter);
      // Text-only chapters have already passed the graph validator in loadEpisode.
      if (!episode.content?.sceneUrl) {
        record('verified');
        setChecked({ chapter, warnings: [] });
        return;
      }
      let warnings: string[] = [];
      const cache = installed ? await openMediaCache() : null;
      await verifyBaReader(
        cache,
        installed ? episode : chapter,
        installed ? (files ?? []) : chapter.assets,
        signal,
        (issues) => {
          warnings = issues;
        },
      );
      signal.throwIfAborted();
      record(warnings.length ? 'warning' : 'verified');
      setChecked({ chapter, warnings });
    })().catch((reason) => {
      if (signal.aborted) return;
      if (ba) record('failed');
      setSkipping(false);
      setError(
        reason instanceof Error
          ? reason.message
          : 'The chapter could not be loaded.',
      );
    });
    return () => controller.abort();
  }, [
    episode,
    attempt,
    setSkipping,
    setData,
    acquired,
    installed,
    ba,
    files,
    ba && loaded,
    ba && busy,
  ]);
  useEffect(() => {
    if (!checked || checked.warnings.length) return;
    const timer = window.setTimeout(() => setLoaded(checked.chapter), 600);
    return () => window.clearTimeout(timer);
  }, [checked]);
  const atGate =
    localLibrary !== null &&
    (!acquired ||
      !!(error && (!installed || ba) && hasOnlineSource(episode)) ||
      (ba && busy && !loaded));
  useEffect(() => {
    if (atGate || error || checked?.warnings.length) {
      autoTarget.current = undefined;
      setSkipping(false);
    }
  }, [atGate, error, checked, autoTarget, setSkipping]);
  if (atGate) {
    const cover = eventArtwork(eventForEpisode(episode));
    const browserImport = isBaImport(episode) && !window.onlystoryDesktop;
    const known =
      transfer && (transfer.fraction != null || transfer.filesTotal);
    return (
      <main className="reader-gate acquisition-gate">
        <Link
          className="back-link"
          to={back}
          state={{ from: location.state?.catalogFrom }}
        >
          <ArrowLeft size={16} />
          {t('Back to stories')}
        </Link>
        <section>
          {cover && <EventCover cover={cover} className="gate-cover" />}
          <h1>{hasOnlineSource(episode) ? title : t('Downloader pending')}</h1>
          {!busy && <StoryLimitations episode={episode} data={data} details />}
          {ba && !busy && (error || installation?.baIntegrity === 'failed') && (
            <div role="alert" className="error-text" data-ba-integrity="failed">
              <strong>{t('Story integrity check failed')}</strong>
              <p>
                {error ||
                  t('Missing or damaged files. Download this story again.')}
              </p>
            </div>
          )}
          {!hasOnlineSource(episode) ? (
            <p>
              {t(
                'This story does not have a verified downloader yet. Its catalog and saved progress remain on this device.',
              )}
            </p>
          ) : busy ? (
            <>
              <p role="status">
                {t(transfer.message ?? 'Downloading')}
                {known
                  ? ` · ${Math.round(transferFraction(transfer) * 100)}%`
                  : '…'}
              </p>
              <progress
                aria-label={t('Downloading {story}', { story: title })}
                max={1}
                value={known ? transferFraction(transfer) : undefined}
              />
              <div className="gate-actions">
                <button onClick={() => cancel(episode.id)}>
                  {t('Cancel download')}
                </button>
                <Link to="/downloads">{t('View downloads')}</Link>
              </div>
            </>
          ) : (
            <>
              {transfer?.status === 'failed' ? (
                <p role="alert" className="error-text">
                  {downloadError(transfer.error, t)}
                </p>
              ) : transfer?.status === 'canceled' ? (
                <p role="status">
                  {t('Download canceled. Retry to reuse saved files.')}
                </p>
              ) : (
                <p>
                  {browserImport
                    ? t(
                        'Download or import this story’s original files for offline reading.',
                      )
                    : t('Download this story for offline reading.')}
                </p>
              )}
              {browserImport ? (
                <Link
                  className="button primary-button"
                  to={`/downloads/${episode.id}`}
                  state={{
                    ...location.state,
                    readAfter: true,
                    route: route?.id,
                  }}
                >
                  <Download size={17} />
                  {t('Import & Read')}
                </Link>
              ) : (
                <button
                  className="primary-button"
                  onClick={() => download(episode)}
                >
                  <Download size={17} />
                  {transfer?.status === 'failed'
                    ? t('Retry download')
                    : t('Download & Read')}
                </button>
              )}
              {error && (
                <button
                  className="retry-local"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  {t('Retry chapter')}
                </button>
              )}
            </>
          )}
        </section>
      </main>
    );
  }
  if (loaded && acquired)
    return (
      <Reader
        episode={loaded}
        autoTarget={autoTarget}
        skipping={skipping}
        setSkipping={setSkipping}
      />
    );
  if (ba && acquired) {
    const warnings = checked?.warnings ?? [];
    const status = error
      ? 'failed'
      : !checked
        ? 'checking'
        : warnings.length
          ? 'warning'
          : 'verified';
    return (
      <main className="reader-gate acquisition-gate" data-ba-integrity={status}>
        <Link
          className="back-link"
          to={back}
          state={{ from: location.state?.catalogFrom }}
        >
          <ArrowLeft size={16} />
          {t('Back to stories')}
        </Link>
        <section>
          <h1>{title}</h1>
          {error ? (
            <>
              <p role="alert" className="error-text">
                {t('Story integrity check failed')} · {error}
              </p>
              <button onClick={() => setAttempt((v) => v + 1)}>
                {t('Retry chapter')}
              </button>
            </>
          ) : !checked ? (
            <>
              <p role="status">{t('Checking story integrity')}</p>
              <progress aria-label={t('Checking story integrity')} />
              <p>
                {episode.content?.sceneUrl
                  ? t('Checking passages, choices, scenes and media files.')
                  : t('Checking passages and choices.')}
              </p>
            </>
          ) : warnings.length ? (
            <>
              <h2 role="alert">{t('Playback warnings')}</h2>
              <ul className="ba-integrity-issues">
                {warnings.map((warning, i) => (
                  <li key={i}>{warning}</li>
                ))}
              </ul>
              {transfer?.status === 'failed' && (
                <p role="alert" className="error-text">
                  {downloadError(transfer.error, t)}
                </p>
              )}
              <div className="gate-actions">
                {installed && canRepairBa(episode) && (
                  <button onClick={() => download(episode)}>
                    {t('Download again')}
                  </button>
                )}
                <button
                  className="primary-button"
                  data-ba-continue
                  onClick={() => setLoaded(checked.chapter)}
                >
                  {t('Continue anyway')}
                </button>
              </div>
            </>
          ) : (
            <p role="status" className="downloaded-mark">
              <Check size={16} />
              {t('Story integrity verified')}
            </p>
          )}
        </section>
      </main>
    );
  }
  return (
    <main className="reader-gate">
      <Link
        className="back-link"
        to={back}
        state={{ from: location.state?.catalogFrom }}
      >
        <ArrowLeft size={16} />
        {t('Back to stories')}
      </Link>
      <EmptyState
        title={error ? t('Chapter unavailable') : t('Loading chapter')}
      >
        {error ? t(error) : t('Loading the original text.')}
      </EmptyState>
      {error ? (
        <button onClick={() => setAttempt((value) => value + 1)}>
          {t('Retry chapter')}
        </button>
      ) : (
        <p role="status">{t('Loading…')}</p>
      )}
      {skipping ? (
        <IconButton
          label={t('Stop fast-forward')}
          onClick={() => setSkipping(false)}
        >
          <SkipForward size={20} />
        </IconButton>
      ) : null}
    </main>
  );
}

// Keep character ticks local. Only completion changes the reader controls,
// scene playback, seen history and auto-advance timer.
function DialogueText({
  text,
  speed,
  pauses,
  paused,
  complete,
  onComplete,
}: {
  text: string;
  speed: number;
  pauses: Scene['textPauses'];
  paused: boolean;
  complete: boolean;
  onComplete: () => void;
}) {
  // The source determines timing even if an extension annotates the DOM.
  const characters = useMemo(
    () =>
      Array.from(text, (char) => ({ char, ref: createRef<HTMLSpanElement>() })),
    [text],
  );
  const cursor = useRef(0);
  useLayoutEffect(() => {
    // Keep the whole line selectable. Only opacity changes between commits.
    characters.forEach(({ ref }, index) => {
      ref.current!.style.opacity =
        complete || index < cursor.current ? '1' : '0';
    });
    if (paused || complete || !speed || cursor.current >= characters.length)
      return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const index = cursor.current;
      const pause = (pauses ?? []).reduce(
        (total, point) => total + (point.offset === index ? point.delay : 0),
        0,
      );
      timer = setTimeout(
        () => {
          cursor.current++;
          // Reveal the last character in the same commit as the Next control.
          if (cursor.current === characters.length) {
            onComplete();
            return;
          }
          characters[index].ref.current!.style.opacity = '1';
          schedule();
        },
        1000 / speed + pause,
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [characters, paused, complete, speed, pauses, onComplete]);

  return (
    <p aria-live="polite" aria-atomic="true">
      {characters.map(({ char, ref }, index) => (
        <span key={index} ref={ref}>
          {char}
        </span>
      ))}
    </p>
  );
}

function Reader({
  episode,
  skipping,
  autoTarget,
  setSkipping,
}: {
  episode: NonNullable<ReturnType<typeof episodeById>>;
} & PlaybackControl) {
  const { t, locale: uiLocale } = useI18n();
  const store = useStore();
  const event = eventForEpisode(episode);

  const preferences = usePlaybackPreferences();
  const p = useMemo(
    () => baReadingPreferences(episode, preferences),
    [episode, preferences],
  );
  const textOnly = episode.readingMode === 'text' || p.layout === 'text';
  const ui = useUi();
  const narrow = useNarrow();
  const online = useOnline();
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const route = routePosition(params.get('route'), episode);
  const following = route
    ? route.next && resolveGroup(route.next.group, episodeById, route.region)
    : nextStory(event, episode);
  const followingUrl =
    following &&
    readerUrl(following, store.data.saves[following.id], route?.id);
  const nextSection = route?.next?.section;
  const nextTitle =
    nextSection &&
    (p.catalogLocale === 'en' ? nextSection.english : nextSection.title);
  const fixture = (params.get('fixture') ?? 'normal') as Fixture;
  const game = gameById(episode.game)!;
  const [initial] = useState(() => {
    try {
      const saved = store.data.saves[episode.id];
      if (!params.get('line'))
        return {
          save: saved ? resumeSave(episode, saved) : startSave(episode),
          error: '',
        };
      const restored = restorePassage(
        episode,
        params.get('line')!,
        params.get('choices'),
      );
      return {
        save: {
          ...restored,
          seen: [...new Set([...restored.seen, ...(saved?.seen ?? [])])],
          videoTime:
            saved?.frames.at(-1)?.node === restored.frames.at(-1)?.node
              ? saved.videoTime
              : 0,
        },
        error: '',
      };
    } catch (error) {
      return {
        save: startSave(episode),
        error:
          error instanceof Error
            ? error.message
            : 'This passage is unavailable.',
      };
    }
  });
  const [linkError, setLinkError] = useState(initial.error);
  const [save, setSave] = useState<ReadingSave>(() => ({
    ...initial.save,
    route: route?.id,
  }));
  const [sceneRevision, setSceneRevision] = useState(0);
  const latest = useRef(save);
  const [panel, setPanel] = useState<ReaderPanel | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [onlyBookmarks, setOnlyBookmarks] = useState(false);
  const [includeUnread, setIncludeUnread] = useState(false);
  const [auto, setAuto] = useState(
    () => !!route && autoTarget.current === episode.id,
  );
  useEffect(() => {
    autoTarget.current = undefined;
  }, [autoTarget]);
  const [hidden, setHidden] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [videoDone, setVideoDone] = useState(false);
  const [completedReveal, setCompletedReveal] = useState<string | null>(null);
  const [voiceDone, setVoiceDone] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [voiceError, setVoiceError] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const voiceAnalysis = useRef<{
    context: AudioContext;
    analyser: AnalyserNode;
    samples: Float32Array<ArrayBuffer>;
  } | null>(null);
  const [readySceneKey, setReadySceneKey] = useState<string | null>(null);
  const [loadedSceneEpisode, setLoadedSceneEpisode] = useState<string | null>(
    null,
  );
  const voiceLevel = useCallback(() => {
    const analysis = voiceAnalysis.current;
    if (!analysis || !audio.current || audio.current.paused) return 0;
    analysis.analyser.getFloatTimeDomainData(analysis.samples);
    return Math.sqrt(
      analysis.samples.reduce((sum, value) => sum + value * value, 0) /
        analysis.samples.length,
    );
  }, []);
  useEffect(() => {
    if (episode.renderer?.id !== 'pjsk' || !audio.current) return;
    const context = new AudioContext();
    const source = context.createMediaElementSource(audio.current);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    analyser.connect(context.destination);
    voiceAnalysis.current = {
      context,
      analyser,
      samples: new Float32Array(analyser.fftSize),
    };
    const resume = () => {
      void context.resume();
    };
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
    return () => {
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
      source.disconnect();
      analyser.disconnect();
      voiceAnalysis.current = null;
      void context.close();
    };
  }, [episode.id]);
  const music = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const enable = () => {
      if (audio.current?.src)
        void audio.current
          .play()
          .then(() => {
            setAudioBlocked(false);
            setVoiceDone(false);
          })
          .catch(() => setAudioBlocked(true));
    };
    window.addEventListener('onlystory-enable-audio', enable);
    return () => window.removeEventListener('onlystory-enable-audio', enable);
  }, []);
  const choice = useRef<HTMLButtonElement>(null);
  const sceneRegion = useRef<HTMLElement>(null);
  const dialogueRegion = useRef<HTMLDivElement>(null);
  const sceneGesture = useRef<{
    x: number;
    y: number;
    dragged: boolean;
    selected: boolean;
  } | null>(null);
  const node = nodeOf(episode, save);
  const sceneKey = `${node.id}:${sceneRevision}`;
  const skippedBattle = battleNotice(episode, node);
  useEffect(() => {
    if (!skippedBattle || route) return;
    setAuto(false);
    setSkipping(false);
  }, [skippedBattle, setSkipping, route?.id]);
  const setSceneReady = useCallback(
    (ready: boolean) => {
      setReadySceneKey(ready ? sceneKey : null);
      if (ready) setLoadedSceneEpisode(episode.id);
    },
    [sceneKey, episode.id],
  );
  const gfl1Frame =
    episode.renderer?.id === 'gfl1'
      ? (episode.renderer.payload as Gfl1Program).frames[node.id]
      : undefined;
  const showChoices =
    node.kind === 'choice' &&
    (!gfl1Frame?.interaction ||
      gfl1Frame.interaction.kind === 'quiz' ||
      (gfl1Frame.interaction.kind === 'exploration' &&
        (textOnly || !gfl1Frame.interaction.spots.length)));
  const [sceneStatus, setSceneStatus] = useState({ node: '', ready: false });
  const [finishSceneVersion, setFinishSceneVersion] = useState(0);
  const [sceneReplay, setSceneReplay] = useState({
    episode: '',
    node: '',
    version: 0,
  });
  useEffect(() => {
    setSceneReplay((request) =>
      request.node &&
      (request.episode !== episode.id || request.node !== node.id)
        ? { ...request, node: '' }
        : request,
    );
  }, [episode.id, node.id]);
  const onSceneReady = useCallback(
    (node: string, ready: boolean) => setSceneStatus({ node, ready }),
    [],
  );
  const sceneReady =
    textOnly ||
    (episode.renderer?.id === 'pjsk'
      ? readySceneKey === sceneKey
      : episode.renderer?.id === 'ba-scene'
        ? node.kind === 'video' ||
          (sceneStatus.node === node.id && sceneStatus.ready)
        : true);
  const textReady = episode.renderer?.id !== 'ba-scene' || sceneReady;
  const rememberedPath = useRef(save.frames);
  if (
    !save.frames.every((frame, index) =>
      matchesRememberedFrame(frame, rememberedPath.current[index]),
    )
  )
    rememberedPath.current = save.frames;
  const timeline = useMemo(
    () => readingTimeline(episode, save, rememberedPath.current),
    [episode, save],
  );
  const selectSceneMarkers = useMemo(createSceneMarkerSelector, []);
  const specialScenes = useMemo(
    () => selectSceneMarkers(episode, timeline.frames),
    [selectSceneMarkers, episode, timeline.frames],
  );
  const canSkip =
    canFastForward(node) || (node.kind === 'end' && !!following?.id);
  const { text, speaker } = passageText(node, p);
  const pauses = useMemo(() => dialoguePauses(node, p), [node, p]);
  useEffect(() => {
    if (sceneRegion.current) sceneRegion.current.scrollTop = 0;
    if (dialogueRegion.current) dialogueRegion.current.scrollTop = 0;
  }, [node.id]);
  const revealKey = `${node.id}:${p.textLocale}:${p.textVariant}:${p.playerName}:${sceneReplay.version}`;
  const finishReveal = useCallback(
    () => setCompletedReveal(revealKey),
    [revealKey],
  );
  const complete =
    textReady &&
    (skipping ||
      (!textOnly &&
        episode.renderer?.id === 'ba-scene' &&
        isBaScreenTextStep(episode.renderer.payload as BaProgram, node.id)) ||
      !text ||
      completedReveal === revealKey ||
      p.textSpeed === 0 ||
      node.kind !== 'text');
  const unsupported = fixture === 'unsupported' || node.kind === 'unsupported';
  const installed = isInstalled(store.data, episode);
  const installation = store.data.installations?.[episode.id];
  const installedMovieVariant =
    store.data.installed[episode.id] === true &&
    !!installation?.voices.length &&
    (!installation.variants ||
      installation.variants.some((variant) =>
        variant.startsWith(`${p.textVariant}:`),
      )) &&
    episode.nodes.some(
      (node) => node.movieStreams || node.femaleVideo?.streams,
    );
  const offline = fixture === 'offline' || !online;
  const expired = fixture === 'expired';
  const unavailable =
    offline &&
    !installed &&
    !installedMovieVariant &&
    episode.readingMode !== 'text';
  const needsDownload =
    !installed && episode.availability === 'remote' && !offline;
  const originalVoice =
    (episode.renderer?.id !== 'ba-scene' || (sceneReady && !skipping)) &&
    p.voiceVolume > 0 &&
    node.voice
      ? fixture === 'missing-voice'
        ? '/demo/voice-unavailable.wav'
        : node.voice
      : undefined;
  const importedVoice = useImportedBaVoice(
    episode.game === 'ba' && sceneReady && !skipping && p.voiceVolume > 0
      ? baVoiceKey(node)
      : undefined,
  );
  const activeVoice = originalVoice ?? importedVoice.url;
  const voiceUrl = useMediaUrl(originalVoice) ?? importedVoice.url;
  const musicUrl = useMediaUrl(
    episode.renderer?.id === 'gfl1'
      ? node.bgm
      : episode.renderer
        ? undefined
        : '/demo/music.wav',
  );
  const bookmarkKey = `${episode.id}:${node.id}:${JSON.stringify(save.frames.at(-1)!.answers)}`;
  const bookmarked = store.data.bookmarks.some((b) => b.id === bookmarkKey);
  const from = route
    ? routeUrl(route.id, route.group)
    : typeof location.state?.from === 'string' &&
        location.state.from.startsWith('/')
      ? location.state.from
      : eventUrl(event) +
        (episode.preview ? '?previews=1' : episode.origin ? '' : '?examples=1');
  const returnState = { from: location.state?.catalogFrom };
  const blocked = !!linkError || expired || unavailable || needsDownload;
  const quizPrompt =
    episode.game === 'ba' && node.kind === 'choice' ? text.trim() : '';
  const canAutoRead =
    node.kind === 'text' ||
    (showChoices && !quizPrompt && !!node.choices?.length) ||
    (node.kind === 'end' && !!route && !!following);
  const autoReady =
    auto &&
    (textOnly || sceneReady) &&
    !panel &&
    !ui.active &&
    !hidden &&
    !blocked &&
    !unsupported &&
    complete &&
    canAutoRead &&
    !(
      p.waitVoice &&
      (importedVoice.pending || (activeVoice && !voiceDone && !voiceError))
    );
  const autoChoicePending = autoReady && showChoices;
  const commit = useCallback(
    (next: ReadingSave, mode: 'advance' | 'seek' = 'seek') => {
      if (mode === 'seek') setSceneRevision((value) => value + 1);
      next = { ...next, route: route?.id };
      latest.current = next;
      setSave(next);
      store.save(next);
      navigate(
        passageUrl(episode, next, new URLSearchParams(location.search)),
        { replace: true, state: location.state },
      );
    },
    [store.save, navigate, episode, location.search, location.state, route?.id],
  );
  const pausePlayback = useCallback(() => {
    setAuto(false);
    setSkipping(false);
  }, [setSkipping]);
  const seek = (_frame: Frame, index: number, frames: Frame[]) => {
    pausePlayback();
    commit({
      ...latest.current,
      frames: frames.slice(0, index + 1),
      completed:
        episode.nodes.find((node) => node.id === _frame.node)?.kind === 'end',
      videoTime: 0,
      updatedAt: new Date().toISOString(),
    });
  };
  useEffect(() => {
    const line = params.get('line');
    const answers = params.get('choices') ?? '{}';
    const currentAnswers =
      new URL(
        passageUrl(episode, latest.current),
        window.location.origin,
      ).searchParams.get('choices') ?? '{}';
    if (
      line &&
      (line !== latest.current.frames.at(-1)?.node ||
        answers !== currentAnswers)
    ) {
      pausePlayback();
      try {
        const restored = restorePassage(episode, line, params.get('choices'));
        const merged = {
          ...restored,
          seen: latest.current.seen,
          route: route?.id,
        };
        latest.current = merged;
        setSave(merged);
        setSceneRevision((value) => value + 1);
        store.save(merged);
        setLinkError('');
      } catch (error) {
        setLinkError(
          error instanceof Error ? error.message : 'Invalid passage link.',
        );
      }
    }
  }, [params, episode, store.save, pausePlayback]);
  useEffect(() => {
    if (!blocked) {
      if (!params.get('line')) commit(save);
      else store.save(save);
    }
  }, []);
  useEffect(() => {
    setCompletedReveal(null);
    setVideoDone(false);
    if (node.kind === 'choice' && !blocked)
      requestAnimationFrame(() => choice.current?.focus());
  }, [revealKey, blocked]);
  useEffect(() => {
    // Stopping fast-forward leaves the current line fully visible.
    if (skipping && !blocked) finishReveal();
  }, [skipping, finishReveal, blocked]);
  useEffect(() => {
    // A quick rewind can commit a new passage before this effect runs.
    if (latest.current !== save) return;
    if (!blocked && complete && !save.seen.includes(node.id)) {
      const next = markSeen(save);
      latest.current = next;
      setSave(next);
      store.save(next);
    }
  }, [complete, blocked, node.id, save, store.save]);
  useEffect(() => {
    const player = audio.current;
    setVoiceError(false);
    setVoiceDone(!activeVoice);
    if (
      !player ||
      !voiceUrl ||
      blocked ||
      panel ||
      ui.active ||
      (!textOnly && !sceneReady)
    )
      return;
    setVoiceDone(false);
    player.volume = p.voiceVolume;
    void player.play().catch((error) => {
      if (error.name === 'NotAllowedError') {
        setAudioBlocked(true);
        setVoiceDone(true);
      }
    });
    return () => player.pause();
  }, [voiceUrl, node.id, blocked, sceneReady, textOnly]);
  useEffect(() => {
    if (audio.current) audio.current.volume = p.voiceVolume;
    if (music.current) music.current.volume = p.musicVolume;
  }, [p.voiceVolume, p.musicVolume]);
  useEffect(() => {
    if (!music.current || !musicUrl || blocked || p.musicVolume === 0) {
      music.current?.pause();
      return;
    }
    void music.current.play().catch((error) => {
      if (error.name === 'NotAllowedError') setAudioBlocked(true);
    });
    return () => music.current?.pause();
  }, [musicUrl, blocked, p.musicVolume]);
  useEffect(() => {
    if (panel || ui.active) {
      setAuto(false);
      setSkipping(false);
      audio.current?.pause();
    } else if (activeVoice && voiceUrl && !voiceDone && !voiceError)
      void audio.current?.play().catch(() => setVoiceDone(true));
  }, [panel, ui.active]);
  const open = useCallback(
    (name: ReaderPanel) => {
      setAuto(false);
      setSkipping(false);
      trigger.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setQuery('');
      setPanel(name);
    },
    [setSkipping],
  );
  const next = useCallback(
    (answer?: string, skipMovie = false, repeated = false) => {
      const rapid =
        repeated && episode.renderer?.id === 'pjsk' && node.kind === 'text';
      if (blocked || unsupported) return;
      if (episode.renderer?.id === 'ba-scene' && !sceneReady) {
        setFinishSceneVersion((value) => value + 1);
        return;
      }
      // Once assets are loaded, manual input can interrupt native scene waits.
      // Restore the destination snapshot to cancel delayed commands safely.
      const interrupt =
        episode.renderer?.id === 'pjsk' &&
        node.kind === 'text' &&
        loadedSceneEpisode === episode.id &&
        !sceneReady;
      if (!textOnly && !sceneReady && !rapid && !interrupt) return;
      if (hidden) {
        setHidden(false);
        // A completed interaction must still submit its answer when controls
        // were hidden during its animation. Plain advance only reveals UI.
        if (answer === undefined) return;
      }
      if (!complete && !rapid) {
        // A second key can arrive before React processes a custom event update.
        flushSync(finishReveal);
        return;
      }
      if (node.kind === 'end') {
        if (followingUrl && following) {
          if (auto && route) autoTarget.current = following.id;
          navigate(followingUrl, { state: location.state });
        }
        return;
      }
      if (node.kind === 'video' && !videoDone && !skipMovie) return;
      const result = advance(episode, latest.current, answer);
      if (result !== latest.current)
        commit(result, rapid || interrupt ? 'seek' : 'advance');
    },
    [
      blocked,
      sceneReady,
      loadedSceneEpisode,
      textOnly,
      unsupported,
      node,
      hidden,
      complete,
      finishReveal,
      videoDone,
      episode,
      following,
      followingUrl,
      auto,
      autoTarget,
      route?.id,
      commit,
      navigate,
      location.state,
    ],
  );
  useEffect(() => {
    if (
      !node.scene.autoAdvance ||
      !sceneReady ||
      blocked ||
      panel ||
      ui.active ||
      hidden ||
      skipping
    )
      return;
    const timer = setTimeout(() => next(), 0);
    return () => clearTimeout(timer);
  }, [
    node.id,
    node.scene.autoAdvance,
    sceneReady,
    blocked,
    panel,
    ui.active,
    hidden,
    skipping,
    next,
  ]);
  useEffect(() => {
    if (!autoReady) return;
    const frame = latest.current.frames.at(-1);
    const answer = autoChoicePending ? node.choices?.[0]?.id : undefined;
    const timer = setTimeout(() => {
      // Manual choices and navigation invalidate a pending answer immediately.
      if (latest.current.frames.at(-1) === frame) next(answer);
    }, p.autoDelay * 1000);
    return () => clearTimeout(timer);
  }, [autoReady, autoChoicePending, node.id, node.choices, p.autoDelay, next]);
  useEffect(() => {
    if (!canAutoRead || unsupported) setAuto(false);
  }, [canAutoRead, unsupported]);
  useEffect(() => {
    if (!skipping || blocked || unsupported || panel || ui.active || !canSkip) {
      if (skipping) setSkipping(false);
      return;
    }
    const timer = setTimeout(() => {
      if (node.kind === 'end') {
        next();
        return;
      }
      const result = advance(episode, latest.current);
      if (result !== latest.current) commit(result, 'advance');
      else setSkipping(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [
    skipping,
    node,
    save,
    canSkip,
    setSkipping,
    blocked,
    unsupported,
    panel,
    ui.active,
    episode,
    commit,
    next,
  ]);
  const previous = useCallback(() => {
    setAuto(false);
    setSkipping(false);
    // Navigation can update the URL before React commits the new save state.
    // A quick rewind must use the passage just committed by the previous input.
    const current = latest.current;
    // Show the rewound choices before another keyboard command can arrive.
    if (current.frames.length > 1)
      flushSync(() => commit(rewind(current, current.frames.length - 2)));
  }, [commit, setSkipping]);
  const retryScene = () => {
    const nextParams = new URLSearchParams(params);
    nextParams.delete('fixture');
    navigate(`${location.pathname}?${nextParams}`, {
      replace: true,
      state: location.state,
    });
  };
  const setReadingLanguage = useCallback(
    (locale: typeof p.textLocale) => {
      if (!episode.textLocales?.includes(locale)) return;
      pausePlayback();
      store.preferences({
        games: {
          ...store.data.preferences.games,
          [episode.game]: {
            ...store.data.preferences.games?.[episode.game],
            textLocale: locale,
          },
        },
      });
    },
    [
      episode.game,
      episode.textLocales,
      pausePlayback,
      store.preferences,
      store.data.preferences.games,
    ],
  );
  const saveCheckpoint = useCallback(() => {
    const checkpoint: SavedPoint = {
      id: crypto.randomUUID(),
      episodeId: episode.id,
      label: `${speaker} · ${text.slice(0, 60)}`,
      snapshot: structuredClone(save),
      createdAt: new Date().toISOString(),
    };
    store.setData((old) => ({
      ...old,
      checkpoints: [...old.checkpoints, checkpoint],
    }));
    store.notify(t('Checkpoint saved.'));
  }, [episode.id, speaker, text, save, store.setData, store.notify, t]);
  const execute = useCallback(
    (command: ReaderCommand) => {
      if (hidden && (command === 'next' || command === 'next-repeat')) {
        setHidden(false);
        return;
      }
      if (command.startsWith('choice-')) {
        if (!showChoices || !textReady || hidden || panel || ui.active) return;
        const answer =
          node.choices?.[Number(command.slice('choice-'.length)) - 1];
        if (answer) next(answer.id);
      } else if (command === 'next') next();
      else if (command === 'next-repeat') next(undefined, false, true);
      else if (command === 'previous') previous();
      else if (command === 'auto') {
        if (canAutoRead && !blocked && !unsupported) {
          setSkipping(false);
          setAuto((value) => !value);
        }
      } else if (command === 'skip') {
        setAuto(false);
        if (canSkip && !unsupported && !blocked) setSkipping((value) => !value);
        else
          store.notify(
            t('Fast-forward stops at choices, movies and unavailable scenes.'),
          );
      } else if (
        command === 'history' ||
        command === 'saves' ||
        command === 'information'
      )
        open(command);
      else if (command === 'bookmark') store.bookmark(episode, save, text);
      else if (command === 'chapters') {
        if (narrow) open('chapters');
        else store.preferences({ chaptersOpen: !p.chaptersOpen });
      } else if (command === 'hide') {
        setAuto(false);
        setSkipping(false);
        setHidden((value) => !value);
      } else if (command === 'fullscreen') {
        setMaximized((value) => !value);
      } else if (command === 'checkpoint') {
        saveCheckpoint();
      } else if (command.startsWith('language-')) {
        setReadingLanguage(
          command.slice('language-'.length) as typeof p.textLocale,
        );
      }
    },
    [
      hidden,
      showChoices,
      canAutoRead,
      textReady,
      panel,
      ui.active,
      saveCheckpoint,
      setReadingLanguage,
      next,
      previous,
      node,
      blocked,
      unsupported,
      save,
      canSkip,
      setSkipping,
      p.chaptersOpen,
      open,
      store.bookmark,
      store.preferences,
      store.notify,
      episode,
      text,
      narrow,
      t,
    ],
  );
  // Keep shortcuts in sync with the displayed Reveal / Next action, including
  // when the timer finishes between key presses.
  useLayoutEffect(() => {
    const listener = (event: Event) =>
      execute((event as CustomEvent<ReaderCommand>).detail);
    window.addEventListener('onlystory:reader-command', listener);
    return () =>
      window.removeEventListener('onlystory:reader-command', listener);
  }, [execute]);
  const showChapterSidebar = p.chaptersOpen && !narrow;
  const renderChapterList = () => (
    <div className="chapter-list">
      <label className="search-field">
        <Search size={16} />
        <input
          type="search"
          aria-label={t('Search chapters')}
          value={query}
          placeholder={t('Find a chapter…')}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <nav aria-label={t('Chapters')}>
        {storySections(event, query).map((section) => {
          const links = [...section.main, ...section.independent].map(
            ({ episode: e, branch }) => (
              <Link
                className={`${e.id === episode.id ? 'current' : ''} ${branch ? 'chapter-side' : ''}`}
                key={e.id}
                to={readerUrl(
                  e,
                  store.data.saves[e.id],
                  routePosition(route?.id, e)?.id,
                )}
                state={{ from, catalogFrom: location.state?.catalogFrom }}
                onClick={() => setPanel(null)}
              >
                <small>{String(e.order).padStart(2, '0')}</small>
                <span>
                  <strong>{episodeTitle(e, p.catalogLocale)}</strong>
                  {branch ? (
                    <small>
                      {t('Side story')}
                      {branch.title ? ` · ${branch.title}` : ''}
                    </small>
                  ) : null}
                </span>
                {isRead(store.data, e) ? <Check size={14} /> : null}
              </Link>
            ),
          );
          const chapterTitle = section.chapter
            ? localizedTitle(
                section.chapter.title,
                section.chapter.titleLocales,
                p.catalogLocale,
              )
            : '';
          return section.chapter ? (
            <details
              className="reader-chapter-section"
              key={`${section.id}:${!!query}`}
              open={!!query || section.id === episode.chapter?.id}
            >
              <summary>{chapterTitle}</summary>
              <nav aria-label={chapterTitle}>{links}</nav>
            </details>
          ) : (
            <nav key={section.id} aria-label={t('Event stories')}>
              {links}
            </nav>
          );
        })}
      </nav>
    </div>
  );
  const chapterList =
    showChapterSidebar || panel === 'chapters' ? renderChapterList() : null;
  const enabledNext =
    !blocked &&
    !unsupported &&
    node.kind !== 'choice' &&
    (node.kind !== 'end' || !!following?.id) &&
    (node.kind !== 'video' || videoDone);
  const history = useMemo(() => {
    if (panel !== 'history') return null;
    const nodes = new Map<string, StoryNode>();
    for (const line of episode.nodes)
      if (!nodes.has(line.id)) nodes.set(line.id, line);
    const search = query.toLowerCase();
    const bookmarks = onlyBookmarks
      ? new Set(
          store.data.bookmarks
            .filter((point) => point.episodeId === episode.id)
            .map((point) => point.snapshot.frames.at(-1)?.node),
        )
      : null;
    const row = (line: StoryNode) => ({
      id: line.id,
      ...passageText(line, p),
    });
    const matches = ({ id, speaker, text }: ReturnType<typeof row>) =>
      (!bookmarks || bookmarks.has(id)) &&
      (!search || `${speaker} ${text}`.toLowerCase().includes(search));

    // Keep each visit's original frame index for rewinding through choices.
    const active = save.frames
      .map((frame, index) => ({ ...row(nodes.get(frame.node)!), index }))
      .filter(matches);
    if (!includeUnread) return { active, extra: [] };
    const path = new Set(save.frames.map((frame) => frame.node));
    const seen = new Set(save.seen);
    const extra = episode.nodes
      .filter((line) => !path.has(line.id))
      .map((line) => ({ ...row(line), seen: seen.has(line.id) }))
      .filter(matches);
    return { active, extra };
  }, [
    panel,
    episode,
    query,
    onlyBookmarks,
    store.data.bookmarks,
    p,
    save,
    includeUnread,
  ]);
  const checkpoints = store.data.checkpoints.filter(
    (point) => point.episodeId === episode.id,
  );
  if (blocked)
    return (
      <main className="reader-gate">
        <Link className="back-link" to={from}>
          <ArrowLeft size={16} />
          {t('Back to stories')}
        </Link>
        <EmptyState
          title={
            linkError
              ? t('Passage unavailable')
              : expired
                ? t('Server session expired')
                : unavailable
                  ? t('This episode is not on this device')
                  : t('Download this episode')
          }
        >
          {linkError ||
            (expired
              ? t(
                  'Your local progress is safe. Reconnect to your private server or return to your device library.',
                )
              : unavailable
                ? t(
                    'The server is disconnected. Read an installed episode or reconnect to download this one.',
                  )
                : t(
                    'The sample media will be cached on this device. Downloads do not require a game installation.',
                  ))}
        </EmptyState>
        <div className="gate-actions">
          {linkError ? (
            <button
              onClick={() => {
                setLinkError('');
                commit(startSave(episode));
              }}
            >
              {t('Open episode from the start')}
            </button>
          ) : expired || unavailable ? (
            <>
              <button
                onClick={() => {
                  store.preferences({ source: 'device' });
                  navigate('/games');
                }}
              >
                {t('Return to device library')}
              </button>
              <button onClick={retryScene}>{t('Reconnect preview')}</button>
            </>
          ) : (
            <>
              <button
                className="primary-button"
                onClick={() => store.download(episode)}
                disabled={store.transfers[episode.id]?.status === 'downloading'}
              >
                <Download size={17} />
                {store.transfers[episode.id]?.status === 'downloading'
                  ? t('Downloading…')
                  : t('Download & Read')}
              </button>
              <Link to="/downloads">{t('View downloads')}</Link>
              {store.transfers[episode.id]?.status === 'failed' ? (
                <p role="alert">{store.transfers[episode.id].error}</p>
              ) : null}
            </>
          )}
        </div>
        {fixture !== 'normal' ? (
          <p className="page-note">
            {t('Design fixture · no private server is connected.')}
          </p>
        ) : null}
      </main>
    );
  return (
    <main
      className={`reader-page layout-${textOnly ? 'text' : p.layout} ${(p.dialogueOpacity ?? 1) < 0.5 ? 'dialogue-clear' : ''} ${hidden ? 'hide-ui' : ''} ${maximized ? 'reader-maximized' : ''}`}
      style={
        {
          '--game-accent': game.accent,
          '--reader-font-size': `${p.fontSize}px`,
          '--dialogue-opacity': p.dialogueOpacity ?? 1,
          '--chapter-width': `${p.panelWidth}px`,
        } as CSSProperties
      }
    >
      <header className="reader-header">
        <Link
          className="icon-link"
          to={from}
          state={returnState}
          aria-label={t('Back to stories')}
        >
          <ArrowLeft size={19} />
        </Link>
        <div>
          <strong>{episodeTitle(episode, p.catalogLocale)}</strong>
          <small>
            {textOnly ? (
              <span className="mobile-reading-mode">文字模式 · </span>
            ) : null}
            {route ? t(routeNames[route.id]) : game.name} <span> / </span>{' '}
            {localizedTitle(
              episode.story,
              episode.collectionLocales,
              p.catalogLocale,
            )}
          </small>
        </div>
        <span className="sample-label">
          {episode.game === 'ba' && episode.origin === 'game'
            ? t(baModeLabels[p.textLocale][textOnly ? 'text' : 'scene'])
            : episode.game === 'gfl1' && episode.origin === 'game'
              ? textOnly
                ? t('English · Text mode')
                : t('English · Original scenes')
              : textOnly
                ? t(
                    episode.textLocales?.includes('ja')
                      ? 'Japanese · Text mode'
                      : 'Chinese · Text mode',
                  )
                : episode.origin === 'game'
                  ? episode.preview
                    ? t('Chinese · Original opening')
                    : t('Chinese · Original scenes')
                  : t('Design fixture')}
        </span>
        {episode.origin === 'game' ? (
          <IconButton
            label={t('Story information')}
            onClick={() => open('information')}
          >
            <Info size={17} />
          </IconButton>
        ) : null}
        <IconButton
          label={maximized ? t('Restore reader') : t('Maximize reader')}
          shortcut="F11"
          aria-pressed={maximized}
          onClick={() => execute('fullscreen')}
        >
          <Maximize size={17} />
        </IconButton>
      </header>
      <div className="reading-workspace">
        {showChapterSidebar ? (
          <aside className="chapter-sidebar">
            <h2>{t('Chapters')}</h2>
            {chapterList}
          </aside>
        ) : null}
        <section
          className="scene-reader"
          ref={sceneRegion}
          aria-label={t('Story reader')}
          onPointerDown={(event) => {
            sceneGesture.current =
              event.isPrimary && event.button === 0
                ? {
                    x: event.clientX,
                    y: event.clientY,
                    dragged: false,
                    selected: !!window.getSelection()?.toString().trim(),
                  }
                : null;
          }}
          onPointerMove={(event) => {
            const gesture = sceneGesture.current;
            if (
              gesture &&
              Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >
                6
            )
              gesture.dragged = true;
          }}
          onPointerCancel={() => {
            sceneGesture.current = null;
          }}
          onClick={(event) => {
            const gesture = sceneGesture.current;
            sceneGesture.current = null;
            if (
              event.button !== 0 ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.shiftKey ||
              !gesture ||
              gesture.dragged
            )
              return;
            // Artwork is nonselectable, so explicitly clear a prior dialogue
            // selection on a background click. This click only deselects.
            // Whitespace-only image selections must never trap advancement.
            const selection = window.getSelection();
            if (gesture.selected || selection?.toString().trim()) {
              if ((event.target as HTMLElement).closest('.gfl1-stage'))
                selection?.removeAllRanges();
              return;
            }
            if (
              (event.target as HTMLElement).closest(
                'button,a,input,select,textarea,video,audio,summary,[role="button"],[contenteditable="true"]',
              )
            )
              return;
            if (node.kind !== 'video') next();
          }}
        >
          <SceneHost
            episode={episode}
            textLocale={p.textLocale}
            onReadyChange={setSceneReady}
            voiceLevel={voiceLevel}
            fastForward={skipping}
            seekVersion={sceneRevision}
            path={save.frames.map((frame) => frame.node)}
            textOnly={textOnly}
            finishVersion={finishSceneVersion}
            replayVersion={
              sceneReplay.episode === episode.id && sceneReplay.node === node.id
                ? sceneReplay.version
                : 0
            }
            onSceneReady={onSceneReady}
            textComplete={complete}
            key={
              episode.renderer
                ? episode.id
                : `${node.scene.background}-${node.kind}-${fixture}`
            }
            node={node}
            fixture={fixture}
            game={episode.game}
            videoTime={save.videoTime}
            retry={retryScene}
            onVideoEnd={() => setVideoDone(true)}
            onVideoTime={(time) => {
              if (latest.current.frames.at(-1)?.node === node.id) {
                const updated = { ...latest.current, videoTime: time };
                latest.current = updated;
                setSave(updated);
                store.save(updated);
              }
            }}
            skipVideo={() => next(undefined, true)}
          />
          {skippedBattle ? (
            <p className="battle-notice" role="note">
              {t(skippedBattle)}
            </p>
          ) : null}
          {gfl1Frame?.interaction && node.kind === 'choice' ? (
            <Gfl1Interaction
              key={`${node.id}:${sceneRevision}`}
              interaction={gfl1Frame.interaction}
              choices={node.choices}
              onAnswer={next}
              volume={p.soundVolume}
              disabled={blocked || !!panel || !!ui.active}
              textOnly={textOnly}
              locale={p.textLocale}
              reducedMotion={
                p.reducedMotion ||
                window.matchMedia('(prefers-reduced-motion: reduce)').matches
              }
            />
          ) : null}
          {showChoices && textReady ? (
            <div className="story-choices" aria-label={t('Choose a response')}>
              {quizPrompt && <p className="ba-quiz-question">{quizPrompt}</p>}
              {autoChoicePending ? (
                <span id="auto-choice-status" className="sr-only" role="status">
                  {t('Choosing the first response in {seconds} seconds.', {
                    seconds: p.autoDelay,
                  })}
                </span>
              ) : null}
              {node.choices?.map((answer, i) => (
                <button
                  ref={i === 0 ? choice : undefined}
                  key={answer.id}
                  aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
                  aria-describedby={
                    i === 0 && autoChoicePending
                      ? 'auto-choice-status'
                      : undefined
                  }
                  onClick={() => next(answer.id)}
                >
                  {i < 9 ? <kbd aria-hidden="true">{i + 1}</kbd> : null}
                  {i === 0 && autoChoicePending ? (
                    <LoaderCircle
                      aria-hidden="true"
                      size={18}
                      className={`auto-choice-spinner${p.reducedMotion ? '' : ' spin'}`}
                    />
                  ) : null}
                  {playerNameText(
                    (p.textVariant === 'female'
                      ? answer.femaleLabel?.[p.textLocale]
                      : undefined) ?? localizedText(answer.label, p.textLocale),
                    p,
                    node.playerName,
                  )}
                </button>
              ))}
            </div>
          ) : null}
          {unsupported ? (
            <div className="unsupported-notice" role="status">
              <AlertTriangle size={17} />
              <span>
                {t(
                  'This archive contains an unsupported or missing scene. It will not be skipped.',
                )}
              </span>
              <button onClick={() => open('history')}>
                {t('Read available text')}
              </button>
            </div>
          ) : null}
          <div
            className={`dialogue-window window-${node.scene.window ?? 'dialogue'}`}
            ref={dialogueRegion}
            data-skipping={skipping || undefined}
            style={
              node.scene.fontScale
                ? ({
                    '--reader-font-size': `${p.fontSize * node.scene.fontScale}px`,
                  } as CSSProperties)
                : undefined
            }
            hidden={
              node.kind === 'video' ||
              (!!gfl1Frame?.hideDialogue && !textOnly) ||
              (episode.renderer?.id === 'gfl1' &&
                node.kind === 'text' &&
                !text.trim() &&
                !speaker.trim() &&
                !textOnly) ||
              node.scene.autoAdvance ||
              !textReady ||
              node.kind === 'choice' ||
              (!textOnly &&
                episode.renderer?.id === 'ba-scene' &&
                node.scene.window === 'system')
            }
          >
            <div className="speaker-row" hidden={gfl1Frame?.narrator}>
              <span>{speaker}</span>
              {bookmarked ? (
                <Bookmark
                  size={14}
                  fill="currentColor"
                  aria-label={t('Bookmarked')}
                />
              ) : null}
            </div>
            <DialogueText
              key={revealKey}
              text={text}
              speed={p.textSpeed}
              pauses={pauses}
              paused={!textReady || !!panel || !!ui.active}
              complete={complete}
              onComplete={finishReveal}
            />
            {node.kind === 'end' ? (
              <div className={route ? 'episode-end route-end' : 'episode-end'}>
                <span>
                  <Check size={14} />
                  {episode.completionLabel ?? t('Episode finished')}
                </span>
                <Link to={from} state={returnState}>
                  {t('Back to stories')}
                  <ChevronRight size={14} />
                </Link>
                {following && followingUrl ? (
                  <Link
                    className="text-link"
                    to={followingUrl}
                    state={location.state}
                  >
                    {t('Next section ·')} {nextTitle && nextTitle + ' · '}
                    {episodeTitle(following, p.catalogLocale)}
                    <ChevronRight size={14} />
                  </Link>
                ) : route?.next ? (
                  <Link
                    className="text-link"
                    to={routeUrl(route.id, route.next.group)}
                  >
                    {t('Not in catalog')} · {nextTitle}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
      <StoryProgress
        frames={timeline.frames}
        upcoming={timeline.upcoming}
        total={timeline.total}
        choices={timeline.choices}
        locked={timeline.locked}
        current={save.frames.length - 1}
        onPause={pausePlayback}
        onSeek={seek}
        scenes={textOnly ? new Map() : specialScenes}
        onReplay={(frame, index, frames) => {
          setVideoDone(false);
          setSceneReplay((previous) => ({
            episode: episode.id,
            node: frame.node,
            version: previous.version + 1,
          }));
          seek(frame, index, frames);
        }}
      />
      <nav className="reader-toolbar" aria-label={t('Reading controls')}>
        <div className="toolbar-group">
          <IconButton
            label={showChapterSidebar ? t('Collapse chapters') : t('Chapters')}
            shortcut="Ctrl+C"
            aria-pressed={showChapterSidebar}
            onClick={() => execute('chapters')}
          >
            <PanelLeft size={18} />
          </IconButton>
          <IconButton
            label={t('History')}
            shortcut="Ctrl+H"
            onClick={() => open('history')}
          >
            <History size={18} />
          </IconButton>
          <IconButton
            label={bookmarked ? t('Remove bookmark') : t('Bookmark passage')}
            shortcut="B"
            aria-pressed={bookmarked}
            onClick={() => execute('bookmark')}
          >
            <Bookmark size={18} />
          </IconButton>
          <IconButton
            label={t('Save points')}
            className="checkpoint-button"
            onClick={() => open('saves')}
          >
            <Save size={18} />
          </IconButton>
        </div>
        <div className="toolbar-group playback-controls">
          <IconButton
            label={t('Previous passage')}
            shortcut="←"
            disabled={save.frames.length < 2}
            onClick={previous}
          >
            <ChevronLeft size={21} />
          </IconButton>
          <IconButton
            label={auto ? t('Pause auto reading') : t('Auto reading')}
            shortcut="A"
            aria-pressed={auto}
            disabled={!canAutoRead || unsupported}
            onClick={() => execute('auto')}
          >
            {auto ? <Pause size={20} /> : <Play size={20} />}
          </IconButton>
          <IconButton
            label={skipping ? t('Stop fast-forward') : t('Fast-forward')}
            shortcut="F"
            aria-pressed={skipping}
            disabled={!canSkip || unsupported}
            onClick={() => execute('skip')}
          >
            <SkipForward size={20} />
          </IconButton>
          <IconButton
            label={
              !sceneReady
                ? t('Finish scene')
                : !complete
                  ? t('Reveal text')
                  : node.kind === 'end' && following?.id
                    ? t('Next section')
                    : t('Next passage')
            }
            shortcut="Space / →"
            className="advance-button"
            disabled={!enabledNext}
            onClick={() => next()}
          >
            <ChevronRight size={22} />
          </IconButton>
          <span
            className="passage-position"
            aria-label={t('Passage {number}', { number: save.frames.length })}
          >
            {String(save.frames.length).padStart(2, '0')}
          </span>
        </div>
        <div className="toolbar-group utility-controls">
          {(episode.textLocales ?? []).length > 1 ? (
            <select
              aria-label={t('Reading language')}
              value={p.textLocale}
              title={episode
                .textLocales!.map((locale) => t(languageShortcuts[locale]))
                .join(' · ')}
              onChange={(event) =>
                setReadingLanguage(event.target.value as typeof p.textLocale)
              }
            >
              {episode.textLocales!.map((locale) => (
                <option key={locale} value={locale}>
                  {episode.game === 'ba' && locale === 'zh-CN'
                    ? '简体中文'
                    : localeNames[locale]}
                </option>
              ))}
            </select>
          ) : null}
          <IconButton
            label={t('Commands & shortcuts')}
            shortcut="Ctrl+K"
            onClick={() => ui.open('commands')}
          >
            <Command size={18} />
          </IconButton>
          <IconButton
            label={t('Reader settings')}
            shortcut="Ctrl+,"
            onClick={() => ui.open('settings')}
          >
            <Settings2 size={18} />
          </IconButton>
          <IconButton
            label={t('Hide controls')}
            shortcut="U"
            onClick={() => execute('hide')}
          >
            <EyeOff size={18} />
          </IconButton>
        </div>
      </nav>
      {audioBlocked || voiceError ? (
        <div className="audio-status" role="status">
          {voiceError
            ? t('Voice unavailable. Reading can continue.')
            : t('Your browser paused audio.')}
          {audioBlocked ? (
            <IconButton
              label={t('Enable audio')}
              onClick={() => {
                setAudioBlocked(false);
                setVoiceDone(!activeVoice);
                window.dispatchEvent(new Event('onlystory:enable-audio'));
                void music.current?.play();
                void audio.current?.play();
              }}
            >
              <Volume2 size={17} />
            </IconButton>
          ) : null}
        </div>
      ) : null}
      {hidden ? (
        <IconButton
          label={t('Show controls')}
          className="show-controls"
          onClick={() => setHidden(false)}
        >
          <Eye size={19} />
        </IconButton>
      ) : null}
      {maximized ? (
        <IconButton
          label={t('Restore reader')}
          shortcut="F11"
          className="restore-reader"
          onClick={() => setMaximized(false)}
        >
          <Maximize size={19} />
        </IconButton>
      ) : null}
      <audio
        ref={audio}
        src={voiceUrl}
        onEnded={() => setVoiceDone(true)}
        onError={() => {
          setVoiceError(true);
          setVoiceDone(true);
        }}
      />
      <audio ref={music} src={musicUrl} loop />
      {episode.renderer?.id === 'gfl1' ? (
        <Gfl1Effects
          payload={episode.renderer.payload}
          nodeId={node.id}
          seekVersion={sceneRevision}
          enabled={
            !blocked && !skipping && ['text', 'choice'].includes(node.kind)
          }
          volume={p.soundVolume}
          onBlocked={setAudioBlocked}
        />
      ) : null}
      <Panel
        open={panel !== null}
        onClose={() => setPanel(null)}
        title={
          panel === 'history'
            ? t('History')
            : panel === 'chapters'
              ? t('Chapters')
              : panel === 'saves'
                ? t('Save points')
                : panel === 'information'
                  ? t('Story information')
                  : t('History')
        }
        description={
          panel === 'history'
            ? t('Jumping back restores that passage and its branch context.')
            : undefined
        }
        returnFocus={trigger.current}
      >
        {panel === 'chapters' ? (
          chapterList
        ) : history ? (
          <>
            <label className="search-field">
              <Search size={17} />
              <input
                autoFocus
                type="search"
                aria-label={t('Search episode history')}
                placeholder={t('Find a passage…')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={onlyBookmarks}
                onChange={(e) => setOnlyBookmarks(e.target.checked)}
              />
              {t('Bookmarks only')}
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={includeUnread}
                onChange={(event) => setIncludeUnread(event.target.checked)}
              />
              {t('Include unread passages and alternate branches')}
            </label>
            <div className="history-list">
              {history.active.map(({ index, id, speaker, text }) => (
                <button
                  key={`${id}-${index}`}
                  onClick={() => {
                    commit(rewind(save, index));
                    setPanel(null);
                  }}
                >
                  <small>
                    {speaker}
                    <span>{String(index + 1).padStart(2, '0')}</span>
                  </small>
                  <p>{text}</p>
                </button>
              ))}
              {history.extra.map(({ id, speaker, text, seen }) => (
                <section className="history-unread" key={id}>
                  <small>
                    {speaker} · {seen ? t('Alternate branch') : t('Unread')}
                  </small>
                  <p>{text}</p>
                </section>
              ))}
              {!history.active.length && !history.extra.length ? (
                <p className="field-note">{t('No matching passages.')}</p>
              ) : null}
            </div>
          </>
        ) : panel === 'saves' ? (
          <>
            <p className="field-note">
              {t(
                'Progress saves automatically. Named checkpoints keep a separate restorable reading state.',
              )}
            </p>
            <button onClick={saveCheckpoint}>
              <Save size={16} />
              {t('Save current point')}
            </button>
            <div className="checkpoint-list">
              {checkpoints.map((point) => (
                <article key={point.id}>
                  <div>
                    <strong>{point.label}</strong>
                    <small>
                      {new Date(point.createdAt).toLocaleString(uiLocale)}
                    </small>
                  </div>
                  <IconButton
                    label={t('Restore checkpoint')}
                    onClick={() => {
                      try {
                        commit(
                          resumeSave(episode, structuredClone(point.snapshot)),
                        );
                        setPanel(null);
                      } catch (error) {
                        store.notify(
                          t(
                            error instanceof Error
                              ? error.message
                              : 'This checkpoint is unavailable.',
                          ),
                        );
                      }
                    }}
                  >
                    <RotateCcw size={17} />
                  </IconButton>
                  <IconButton
                    label={t('Remove checkpoint')}
                    onClick={() => {
                      store.setData((old) => ({
                        ...old,
                        checkpoints: old.checkpoints.filter(
                          (s) => s.id !== point.id,
                        ),
                      }));
                      store.notify(t('Checkpoint removed.'), {
                        label: t('Undo'),
                        run: () =>
                          store.setData((old) => ({
                            ...old,
                            checkpoints: [...old.checkpoints, point],
                          })),
                      });
                    }}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                </article>
              ))}
            </div>
            {!checkpoints.length ? (
              <p className="field-note">
                {t('No named checkpoints for this episode yet.')}
              </p>
            ) : null}
          </>
        ) : panel === 'information' ? (
          <div className="story-information">
            <h3>
              {['gfl2-event', 'pjsk', 'gfl1', 'ba-scene'].includes(
                episode.renderer?.id ?? '',
              ) && !textOnly
                ? t('Original scene playback')
                : t('Original text reading')}
            </h3>
            <p>
              {episode.renderer?.id === 'pjsk' && !textOnly ? (
                t(
                  'This episode plays original Chinese text with Japanese voices, Live2D characters, motions, facial animation, backgrounds, music and sound effects. Browser transitions and timing approximate the original game.',
                )
              ) : episode.renderer?.id === 'gfl1' && !textOnly ? (
                t(
                  'This chapter uses original Steam global English text, backgrounds, portrait expressions, communication frames, music and sound effects. Portrait placement, transmission scanning and scene transitions approximate the game. A gameplay map is not imported; transmissions retain the previous illustrated background where available. Dialogue voices are not imported. Open the source script to inspect the original commands.',
                )
              ) : episode.renderer?.id === 'ba-scene' && !textOnly ? (
                t(
                  'This chapter plays original JP backgrounds, Spine character animations and expressions, Japanese dialogue voices, music and sound effects. Scene commands and waits follow the archived source script. Assets are stored locally and included in episode downloads.',
                )
              ) : episode.game === 'ba' && textOnly ? (
                t(
                  'Text mode shows the original script and speaker names. Dialogue uses official voices when available and imported clips for unvoiced lines.',
                )
              ) : episode.renderer?.id === 'gfl2-event' && !textOnly ? (
                t(
                  'This chapter plays recovered backgrounds, Live2D models, expressions, holograms and music in original script order. Movies support Chinese and Japanese audio. Regular dialogue has no voice track. Some Unity effects and browser rendering remain approximate.',
                )
              ) : (
                <>
                  {t(
                    'This chapter follows the recovered script rows with original text and speaker names. Character visuals, backgrounds, effects, voice and music are not played in this mode.',
                  )}
                </>
              )}
            </p>
            <p>
              {t(
                'All source commands are retained. Unknown control flow blocks import instead of being treated as ordinary dialogue.',
              )}
            </p>
            <dl>
              <dt>{t('Section')}</dt>
              <dd>
                {episode.order} · {episodeTitle(episode, p.catalogLocale)}
              </dd>
              <dt>{t('Current source')}</dt>
              <dd>
                {node.source?.script} {t('· row')} {node.source?.row}
              </dd>
              <dt>{t('Original passages')}</dt>
              <dd>{episode.nodes.length}</dd>
            </dl>
            {episode.sourceUrl ? (
              <a className="text-link" href={episode.sourceUrl} download>
                {t('Download original script data')}
              </a>
            ) : null}
            {(() => {
              const payloadDiags = (
                episode.renderer?.payload as {
                  diagnostics?: {
                    code: string;
                    row?: number;
                    detail: string;
                  }[];
                } | null
              )?.diagnostics;
              const diagnostics = payloadDiags?.length
                ? payloadDiags
                : episode.dynamicSource?.diagnostics;
              if (!diagnostics?.length) return null;
              return (
                <details className="reader-diagnostics">
                  <summary>
                    {t('Best-effort compatibility notes ({count})', {
                      count: diagnostics.length,
                    })}
                  </summary>
                  <ul>
                    {diagnostics.slice(0, 50).map((item, idx) => (
                      <li key={`${item.code}-${item.row ?? idx}`}>
                        <code>{item.code}</code>
                        {item.row !== undefined
                          ? ` (row ${item.row})`
                          : ''}: {item.detail}
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })()}
          </div>
        ) : null}
      </Panel>
    </main>
  );
}
