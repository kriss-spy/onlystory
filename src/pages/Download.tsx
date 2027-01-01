import { downloadError } from '../download-status';
import { referenceInput } from '../downloads/ba/reference-art';
import { StoryLimitations } from '../components/StoryLimitations';
import { useI18n } from '../i18n';
import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Download, FolderOpen, X } from 'lucide-react';
import { episodeById, gameById } from '../content';
import { gamePreferences } from '../model';
import { readerUrl, routeId } from '../reading-routes';
import { episodeTitle } from '../localized-titles';
import { isInstalled, useStore } from '../store';
import { EmptyState, formatBytes } from '../components/Primitives';
import { cutsceneFiles } from '../playback/ba/cutscene';
import { getDynamicRecipe } from '../downloads/user-catalog';
import { selectedOriginals } from '../downloads/ba';
import { loadBaRecipe, type BaRecipe } from '../downloads/ba-catalog';
import { requiredBaInputs } from '../downloads/ba/output-cache.mjs';
import {
  hasOnlineSource,
  isBaImport,
  isDynamicBa,
} from '../downloads/providers';
import { pjskDownloadById } from '../downloads/pjsk-catalog';

export default function DownloadPage() {
  const { t } = useI18n();
  const { episode: id } = useParams();
  const { state } = useLocation();
  const store = useStore();
  void store.userCatalog;
  const episode = episodeById(id);
  const dynamicBa = !!episode && isDynamicBa(episode);
  const [files, setFiles] = useState<File[]>([]);
  const [missingOnly, setMissingOnly] = useState(true);
  const [baRecipe, setBaRecipe] = useState<BaRecipe>();
  const [recipeError, setRecipeError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setFiles([]);
    setBaRecipe(undefined);
    setRecipeError('');
    if (!episode || !isBaImport(episode) || isDynamicBa(episode)) return;
    const controller = new AbortController();
    void loadBaRecipe(episode, controller.signal)
      .then(async (recipe) => ({
        ...recipe,
        inputs: await requiredBaInputs(recipe),
      }))
      .then(
        (recipe) => {
          if (!controller.signal.aborted) setBaRecipe(recipe);
        },
        (error) => {
          if (!controller.signal.aborted)
            setRecipeError(
              error instanceof Error ? error.message : String(error),
            );
        },
      );
    return () => controller.abort();
  }, [episode, attempt]);
  const matched = useMemo(
    () =>
      new Set(
        baRecipe ? selectedOriginals(files, baRecipe).map((a) => a.id) : [],
      ),
    [files, baRecipe],
  );
  if (!episode || !hasOnlineSource(episode))
    return (
      <EmptyState title={t('Source not available')}>
        <Link to="/downloads">{t('Back to downloads')}</Link>
      </EmptyState>
    );
  const ba = isBaImport(episode),
    desktop = !!window.onlystoryDesktop;
  const recipe = dynamicBa ? getDynamicRecipe(episode.id) : undefined;
  const renders =
    recipe?.kind === 'ba-live' || recipe?.kind === 'ba-local'
      ? [...cutsceneFiles(recipe.cachedSource?.content ?? []).keys()]
      : [];
  const acceptsRenders =
    renders.length > 0 && desktop && recipe?.kind === 'ba-live';
  const recordingHelp = renders.length > 0 && (
    <>
      <p>
        {t(
          'Choose MP4 recordings with these exact names. Include scene audio without the story background music.',
        )}
      </p>
      <ul>
        {renders.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </>
  );
  const acceptsSoundtracks =
    dynamicBa &&
    desktop &&
    episode.dynamicSource?.kind === 'ba-live' &&
    episode.dynamicSource.diagnostics?.some(
      (d) => d.code === 'missing-movie-soundtrack',
    );
  const installed = isInstalled(store.data, episode);
  const integrity = ba && store.data.installations?.[episode.id]?.baIntegrity;
  const href = readerUrl(
    episode,
    store.data.saves[episode.id],
    routeId(state?.route),
  );
  if (installed && state?.readAfter === true)
    return (
      <Navigate
        replace
        to={href}
        state={{ from: state.from, catalogFrom: state.catalogFrom }}
      />
    );
  const title = episodeTitle(
    episode,
    gamePreferences(store.data.preferences, episode.game).catalogLocale,
  );
  if (ba && !dynamicBa && !baRecipe && !installed)
    return (
      <div className="acquisition-page">
        <h2>{title}</h2>
        {recipeError ? (
          <>
            <p role="alert">{recipeError}</p>
            <button onClick={() => setAttempt((value) => value + 1)}>
              {t('Retry')}
            </button>
          </>
        ) : (
          <p role="status">{t('Preparing download instructions…')}</p>
        )}
      </div>
    );
  const job = store.transfers[episode.id];
  const busy = job?.status === 'downloading';
  const total = ba
    ? dynamicBa
      ? 0
      : (baRecipe?.inputs.reduce((n, a) => n + a.bytes, 0) ?? 0)
    : (pjskDownloadById.get(episode.id)?.downloadBytes ?? 0);
  const missingRequired = baRecipe?.inputs.some(
    (input) => !matched.has(input.id) && !referenceInput(input.url),
  );
  const choose = (selected: FileList | null) => {
    if (!selected) return;
    const incoming = [...selected];
    const names = new Set(incoming.map((file) => file.name));
    setFiles((old) => [
      ...old.filter((file) => !names.has(file.name)),
      ...incoming,
    ]);
  };
  return (
    <div className="acquisition-page">
      <Link className="back-link" to="/downloads">
        <ArrowLeft size={16} />
        {t('Episode downloads')}
      </Link>
      <header className="page-title">
        <small className="muted">{gameById(episode.game)?.name}</small>
        <h2>{title}</h2>
        <p>
          {episode.game === 'ba'
            ? t('Japanese text, animated characters, backgrounds and audio.')
            : episode.game === 'pjsk'
              ? t('Chinese text, Live2D scenes and Japanese voices.')
              : null}{' '}
          {total > 0 &&
            t('About {size} of original files.', { size: formatBytes(total) })}
        </p>
      </header>
      <StoryLimitations data={store.data} episode={episode} details />
      {(!dynamicBa || desktop || installed || job) && (
        <section className="acquisition-card" aria-label={t('Get story')}>
          {installed ? (
            <>
              <p className="success-text">
                <Check size={16} />
                {t('Available offline on this device')}
              </p>
              {integrity && (
                <p>
                  {integrity === 'verified'
                    ? t('Story integrity verified')
                    : t('Playback warnings')}
                </p>
              )}
              <Link className="button primary-button" to={href}>
                {t('Read story')}
              </Link>
            </>
          ) : (
            <>
              {busy ? (
                <div role="status" aria-live="polite">
                  <p>
                    {t('{status} · {done} / {total} files', {
                      status: t(job.message || 'Downloading story'),
                      done: job.filesDone ?? 0,
                      total: job.filesTotal ?? '…',
                    })}
                  </p>
                  <progress
                    aria-label={t('Story download progress')}
                    max={job.fraction != null ? 1 : job.filesTotal || 1}
                    value={
                      job.fraction ??
                      (job.filesDone ?? 0) + (job.fileProgress ?? 0)
                    }
                  />
                  <button onClick={() => store.cancel(episode.id)}>
                    <X size={16} />
                    {t('Cancel')}
                  </button>
                  <p className="field-note">
                    {t(
                      'You can leave this page. Keep the app open until the import finishes.',
                    )}
                  </p>
                </div>
              ) : (
                <>
                  {job?.status === 'failed' ? (
                    <p className="error-text" role="alert">
                      {downloadError(job.error, t)}
                    </p>
                  ) : null}
                  {job?.status === 'canceled' ? (
                    <p role="status">
                      {t(
                        'Canceled. Verified source downloads are kept for retry.',
                      )}
                    </p>
                  ) : null}
                  {!ba || desktop ? (
                    <>
                      <button
                        className="primary-button"
                        onClick={() => store.download(episode)}
                      >
                        <Download size={17} />
                        {job?.status === 'failed'
                          ? t('Retry download and import')
                          : t('Download and import')}
                      </button>
                      <p className="field-note">
                        {t(
                          window.onlystoryDesktop?.platform === 'android'
                            ? 'If GitHub is unavailable, the app can use a verified copy from a mirror.'
                            : 'Files come directly from the original sources. Downloads are verified before the story is installed.',
                        )}
                      </p>
                    </>
                  ) : dynamicBa ? null : (
                    <p>
                      {t(
                        'Download the source files below, then choose the files or their folder to import them.',
                      )}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </section>
      )}
      {(acceptsRenders || (acceptsSoundtracks && (installed || !busy))) && (
        <section className="acquisition-card" aria-labelledby="movie-tracks">
          <h2 id="movie-tracks">
            {t(acceptsRenders ? 'Cutscene recordings' : 'Movie soundtracks')}
          </h2>
          {acceptsRenders && recordingHelp}
          {acceptsRenders && installed && (
            <p className="field-note">
              {t(
                'Select all recordings and any separate movie soundtracks again. This replaces the previous import.',
              )}
            </p>
          )}
          {acceptsSoundtracks && (
            <>
              <p>
                {t(
                  'Choose the original Ogg files to include them when downloading this story again.',
                )}
              </p>
              <ul>
                {episode.dynamicSource?.diagnostics
                  ?.filter((d) => d.code === 'missing-movie-soundtrack')
                  .map((d) => (
                    <li key={d.detail}>{d.detail}</li>
                  ))}
              </ul>
            </>
          )}
          <label className="button">
            <FolderOpen size={16} />
            {t(
              acceptsRenders
                ? 'Choose files and download'
                : 'Choose soundtracks and download',
            )}
            <input
              type="file"
              multiple
              accept={acceptsRenders ? '.mp4,.ogg' : '.ogg'}
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const selection = Array.from(event.target.files ?? []);
                event.target.value = '';
                const tracks = selection.filter((file) =>
                  /\.ogg$/i.test(file.name),
                );
                const clips = selection.filter(
                  (file) => !/\.ogg$/i.test(file.name),
                );
                if (selection.length)
                  store.download(episode, undefined, tracks, clips);
              }}
            />
          </label>
          {installed && busy && (
            <p role="status">{t(job.message || 'Downloading story')}</p>
          )}
          {installed && job?.status === 'failed' && (
            <p role="alert">{downloadError(job.error, t)}</p>
          )}
        </section>
      )}
      {installed ? null : dynamicBa ? (
        <section className="acquisition-card" aria-labelledby="originals-title">
          <h2 id="originals-title">{t('Import local media files')}</h2>
          <p>
            {t(
              'Select a folder with original Blue Archive media files, or import text directly in best-effort mode.',
            )}
          </p>
          {!acceptsRenders && recordingHelp}
          <div className="button-row">
            <label className="button">
              <FolderOpen size={16} />
              {t('Choose files')}
              <input
                className="sr-only"
                aria-label={t('Choose original files')}
                type="file"
                multiple
                disabled={busy}
                onChange={(event) => choose(event.target.files)}
              />
            </label>
            <label className="button">
              <FolderOpen size={16} />
              {t('Choose folder')}
              <input
                className="sr-only"
                aria-label={t('Choose original folder')}
                type="file"
                multiple
                ref={(input) => {
                  input?.setAttribute('webkitdirectory', '');
                }}
                disabled={busy}
                onChange={(event) => choose(event.target.files)}
              />
            </label>
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => store.download(episode, files)}
            >
              {state?.readAfter === true
                ? t('Import & Read')
                : t('Import story')}
            </button>
          </div>
          {files.length ? (
            <p role="status">
              {t('{count} local files selected.', { count: files.length })}
            </p>
          ) : null}
        </section>
      ) : baRecipe ? (
        <section className="acquisition-card" aria-labelledby="originals-title">
          <h2 id="originals-title">{t('Import original files')}</h2>
          <p>
            {t(
              'Choose files you have already downloaded. Onlystory processes them on this device.',
            )}
          </p>
          <div className="button-row">
            <label className="button">
              <FolderOpen size={16} />
              {t('Choose files')}
              <input
                className="sr-only"
                aria-label={t('Choose original files')}
                type="file"
                multiple
                disabled={busy}
                onChange={(event) => choose(event.target.files)}
              />
            </label>
            <label className="button">
              <FolderOpen size={16} />
              {t('Choose folder')}
              <input
                className="sr-only"
                aria-label={t('Choose original folder')}
                type="file"
                multiple
                ref={(input) => {
                  input?.setAttribute('webkitdirectory', '');
                }}
                disabled={busy}
                onChange={(event) => choose(event.target.files)}
              />
            </label>
            <button
              className="primary-button"
              disabled={busy || missingRequired}
              onClick={() => store.download(episode, files)}
            >
              {state?.readAfter === true
                ? t('Import & Read')
                : t('Import story')}
            </button>
          </div>
          <p role="status">
            {t('{selected} / {total} original files selected.', {
              selected: matched.size,
              total: baRecipe.inputs.length,
            })}
            {files.length ? (
              <> {t('File contents will be verified during import.')}</>
            ) : null}
          </p>
          <details open={!desktop && !installed}>
            <summary>
              {!missingRequired && matched.size < baRecipe.inputs.length
                ? t('Source files · Only optional files remaining')
                : t('Source files · {count} remaining', {
                    count: baRecipe.inputs.length - matched.size,
                  })}
            </summary>
            <label className="check">
              <input
                type="checkbox"
                checked={missingOnly}
                onChange={(event) => setMissingOnly(event.target.checked)}
              />{' '}
              {t('Show missing files only')}
            </label>
            <ol className="source-files">
              {baRecipe.inputs
                .filter((a) => !missingOnly || !matched.has(a.id))
                .map((input) => (
                  <li key={input.id}>
                    <a
                      href={input.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {decodeURIComponent(
                        new URL(input.url).pathname.split('/').at(-1)!,
                      )}
                    </a>
                    <span>
                      {formatBytes(input.bytes)}
                      {referenceInput(input.url) ? t(' · Optional') : ''}
                      {matched.has(input.id) ? t(' · Selected') : ''}
                    </span>
                  </li>
                ))}
            </ol>
          </details>
        </section>
      ) : null}
    </div>
  );
}
