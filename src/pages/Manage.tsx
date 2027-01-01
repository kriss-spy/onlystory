import { memo, useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Download, RotateCw, Search, Trash2, X } from 'lucide-react';
import { allEpisodes, gameById, games } from '../content';
import { isInstalled, useStore } from '../store';
import type { Transfer } from '../store';
import {
  gamePreferences,
  passageUrl,
  startSave,
  type Episode,
  type GameId,
} from '../model';
import { EmptyState, formatBytes, IconButton } from '../components/Primitives';
import { useDownloadSelection } from '../components/DownloadSelection';
import { downloadError, transferFraction } from '../download-status';
import { episodeTitle } from '../localized-titles';
import { downloadMatcher } from '../downloads/episode-search';
import { hasOnlineSource, isBaImport } from '../downloads/providers';
import { useI18n } from '../i18n';

export function ManagePage() {
  const { t } = useI18n();
  const { data, userCatalog, transfers, cancel, remove, preferences } =
    useStore();
  void userCatalog;
  const episodes = allEpisodes();
  const { start, eligible } = useDownloadSelection();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const installedOnly = params.get('view') !== 'all';
  const game = games.some((game) => game.id === params.get('game'))
    ? (params.get('game') as GameId)
    : undefined;
  const selectedPreferences = game
    ? gamePreferences(data.preferences, game)
    : data.preferences;
  const collection = episodes.filter((e) =>
    installedOnly
      ? data.installed[e.id]
      : params.get('examples') === '1'
        ? !e.origin
        : e.origin === 'game' &&
          (params.get('previews') === '1' ? e.preview : !e.preview),
  );
  const matches = query && downloadMatcher(query);
  const visible = collection.filter(
    (e) =>
      (installedOnly ||
        params.get('source') !== 'online' ||
        hasOnlineSource(e)) &&
      (installedOnly ||
        !window.onlystoryDesktop ||
        params.get('all') === '1' ||
        hasOnlineSource(e)) &&
      (!game || e.game === game) &&
      (!matches || matches(e)),
  );
  const pageCount = Math.max(1, Math.ceil(visible.length / 60));
  const currentPage = Math.min(page, pageCount);
  const pageEpisodes = visible.slice((currentPage - 1) * 60, currentPage * 60);
  const canRemove = (episode: Episode) =>
    !!data.installed[episode.id] &&
    transfers[episode.id]?.status !== 'downloading';
  const selectable = pageEpisodes.filter(
    (episode) => canRemove(episode) || eligible(episode),
  );
  const allDownloads =
    installedOnly && pageCount > 1 ? visible.filter(canRemove) : [];
  const selectedIds = new Set(selected);
  const chosen = visible.filter((episode) => selectedIds.has(episode.id));
  const removable = chosen.filter(canRemove);
  const toggle = useCallback(
    (id: string) =>
      setSelected((old) =>
        old.includes(id) ? old.filter((x) => x !== id) : [...old, id],
      ),
    [],
  );
  if (installedOnly && !collection.length)
    return (
      <EmptyState
        title={t('No stories installed')}
        action={
          <div className="button-row">
            <Link className="button primary-button" to="/">
              {t('Browse catalog')}
            </Link>
            <Link className="button" to="/downloads/installed?view=all">
              {t('Show all stories')}
            </Link>
          </div>
        }
      >
        {t('Download an event or story to read it offline.')}
      </EmptyState>
    );
  return (
    <div className="manage-page">
      <div className="catalog-toolbar">
        <label className="search-field">
          <Search size={17} />
          <input
            type="search"
            aria-label={t('Search downloads')}
            placeholder={t('Find an episode or game…')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected([]);
              setPage(1);
            }}
          />
        </label>
        <select
          aria-label={t('Download game')}
          value={game ?? 'all'}
          onChange={(event) => {
            setPage(1);
            setSelected([]);
            const next = new URLSearchParams(params);
            if (event.target.value === 'all') next.delete('game');
            else next.set('game', event.target.value);
            setParams(next, { replace: true });
          }}
        >
          <option value="all">{t('All games')}</option>
          {games.map((game) => (
            <option key={game.id} value={game.id}>
              {game.shortName}
            </option>
          ))}
        </select>
        {!installedOnly && window.onlystoryDesktop ? (
          <label className="check">
            <input
              type="checkbox"
              checked={params.get('all') === '1'}
              onChange={(event) => {
                setSelected([]);
                setPage(1);
                const next = new URLSearchParams(params);
                if (event.target.checked) next.set('all', '1');
                else next.delete('all');
                setParams(next, { replace: true });
              }}
            />{' '}
            {t('Show stories awaiting a downloader')}
          </label>
        ) : null}
        {!game || game === 'gfl2' ? (
          <label className="check">
            {game ? t('Movie voice') : t('Default movie voice')}
            <select
              aria-label={t('Download voice language')}
              value={selectedPreferences.voice}
              onChange={(event) => {
                const voice = event.target.value as 'zh-CN' | 'ja';
                preferences(
                  game
                    ? {
                        games: {
                          ...data.preferences.games,
                          [game]: { ...data.preferences.games?.[game], voice },
                        },
                      }
                    : { voice },
                );
              }}
            >
              <option value="zh-CN">中文</option>
              <option value="ja">日本語</option>
            </select>
          </label>
        ) : null}
        <label className="check">
          <input
            type="checkbox"
            checked={!installedOnly}
            onChange={(event) => {
              setPage(1);
              setSelected([]);
              const next = new URLSearchParams(params);
              if (event.target.checked) next.set('view', 'all');
              else next.delete('view');
              setParams(next, { replace: true });
            }}
          />
          {t('Show all stories')}
        </label>
        {chosen.length ? (
          <div className="button-row">
            <span>{t('{count} selected', { count: chosen.length })}</span>
            {chosen.some(eligible) && (
              <button
                aria-label={t('Download selected episodes')}
                onClick={() => {
                  start(chosen.filter(eligible));
                  setSelected([]);
                }}
              >
                <Download size={16} />
                {t('Download')}
              </button>
            )}
            {removable.length > 0 && (
              <button
                aria-label={t('Remove selected episodes')}
                onClick={() => {
                  remove(removable);
                  setSelected([]);
                }}
              >
                <Trash2 size={16} />
                {t('Remove')}
              </button>
            )}
            <IconButton
              label={t('Clear selection')}
              onClick={() => setSelected([])}
            >
              <X size={17} />
            </IconButton>
          </div>
        ) : null}
      </div>
      {!visible.length ? (
        <EmptyState title={t('No matching episodes')}>
          {t('Try another title or game.')}
        </EmptyState>
      ) : (
        <div className="download-list">
          <div className="download-list-heading">
            <div className="button-row">
              <label className="check">
                <input
                  type="checkbox"
                  aria-label={t('Select all visible episodes')}
                  disabled={!selectable.length}
                  checked={
                    selectable.length > 0 &&
                    selectable.every((e) => selectedIds.has(e.id))
                  }
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [
                            ...new Set([
                              ...selected,
                              ...selectable.map((e) => e.id),
                            ]),
                          ]
                        : selected.filter(
                            (id) => !pageEpisodes.some((e) => e.id === id),
                          ),
                    )
                  }
                />
                {t('Select visible')}
              </label>
              {allDownloads.length > 0 && (
                <button
                  disabled={removable.length === allDownloads.length}
                  onClick={() =>
                    setSelected(allDownloads.map((episode) => episode.id))
                  }
                >
                  {t('Select all {count} downloads', {
                    count: allDownloads.length,
                  })}
                </button>
              )}
            </div>
            <span className="field-note">
              {t('Downloads continue while you read.')}
            </span>
          </div>
          {pageEpisodes.map((episode) => (
            <DownloadItem
              key={episode.id}
              episode={episode}
              title={episodeTitle(
                episode,
                gamePreferences(data.preferences, episode.game).catalogLocale,
              )}
              href={passageUrl(
                episode,
                data.saves[episode.id] ?? startSave(episode),
              )}
              removable={!!data.installed[episode.id]}
              job={transfers[episode.id]}
              installed={isInstalled(data, episode)}
              canDownload={eligible(episode)}
              selected={selectedIds.has(episode.id)}
              toggle={toggle}
              start={start}
              cancel={cancel}
              remove={remove}
            />
          ))}
        </div>
      )}
      {pageCount > 1 ? (
        <nav className="button-row" aria-label={t('Download pages')}>
          <button
            disabled={currentPage === 1}
            onClick={() => setPage(currentPage - 1)}
          >
            {t('Previous')}
          </button>
          <span>
            {t('{page} / {pages} · {count} stories', {
              page: currentPage,
              pages: pageCount,
              count: visible.length,
            })}
          </span>
          <button
            disabled={currentPage === pageCount}
            onClick={() => setPage(currentPage + 1)}
          >
            {t('Next')}
          </button>
        </nav>
      ) : null}
      <p className="page-note">
        {t(
          'Removing a story keeps its progress and bookmarks. Undo is available for 30 seconds; unused playback media are then reclaimed. Media needed by other stories and native original-file caches are kept.',
        )}
      </p>
    </div>
  );
}

type DownloadItemProps = Pick<
  ReturnType<typeof useStore>,
  'cancel' | 'remove'
> & {
  episode: Episode;
  href: string;
  title: string;
  removable: boolean;
  start: (episodes: Episode[]) => void;
  job?: Transfer;
  installed: boolean;
  canDownload: boolean;
  selected: boolean;
  toggle: (id: string) => void;
};
const DownloadItem = memo(function DownloadItem({
  episode,
  job,
  installed,
  canDownload,
  selected,
  toggle,
  start,
  title,
  href,
  removable,
  cancel,
  remove,
}: DownloadItemProps) {
  const { t } = useI18n();
  const busy = job?.status === 'downloading';
  return (
    <article className="download-item">
      <input
        aria-label={t('Select {story}', {
          story: `${gameById(episode.game)?.shortName} ${title}`,
        })}
        type="checkbox"
        checked={selected}
        disabled={busy || (!removable && !canDownload)}
        onChange={() => toggle(episode.id)}
      />
      <div className="download-details">
        <small>
          {gameById(episode.game)?.shortName} · {episode.story}
        </small>
        <Link to={href}>{title}</Link>
        <div className="download-status">
          {busy ? (
            <>
              <span>
                {job.message ? t(job.message) : t('Downloading')} ·{' '}
                {formatBytes(job.bytes)}
                {job.filesTotal
                  ? t(' · {done} / {total} files', {
                      done: job.filesDone ?? 0,
                      total: job.filesTotal,
                    })
                  : t(' · Preparing files')}
              </span>
              <progress
                aria-label={t('Downloading {story}', { story: title })}
                max={1}
                value={
                  job.fraction != null || job.filesTotal
                    ? transferFraction(job)
                    : undefined
                }
              />
            </>
          ) : job?.status === 'failed' ? (
            <span className="error-text" role="alert">
              {downloadError(job.error, t)}
            </span>
          ) : job?.status === 'canceled' && !installed ? (
            <span>{t('Download canceled. Your progress is unchanged.')}</span>
          ) : installed ? (
            <span>
              <Check size={12} />
              {t('On this device ·')}{' '}
              {episode.origin === 'game'
                ? episode.game === 'gfl1'
                  ? t('English text, original images and available music')
                  : episode.readingMode === 'text'
                    ? episode.textLocales?.includes('ja')
                      ? t('Japanese text and preserved source scripts')
                      : t('Chinese text and preserved source scripts')
                    : episode.game === 'ba'
                      ? t('Japanese text, animated characters, CGs and audio')
                      : t('Chinese text, CGs, music and sound effects')
                : t('English and Chinese text, English sample voice')}
            </span>
          ) : (
            <span>
              {removable
                ? t(
                    'Files removed or unavailable for the current voice settings.',
                  )
                : !canDownload
                  ? t('Downloader not available yet')
                  : isBaImport(episode) && !window.onlystoryDesktop
                    ? t('Import original files for offline reading')
                    : episode.availability === 'incomplete'
                      ? t(
                          'Partial archive · missing scene is disclosed in the reader',
                        )
                      : t('Available to download')}
            </span>
          )}
        </div>
      </div>
      {busy ? (
        <IconButton
          key="cancel"
          label={t('Cancel download {story}', { story: title })}
          onClick={() => cancel(episode.id)}
        >
          <X size={18} />
        </IconButton>
      ) : removable ? (
        <IconButton
          key="remove"
          label={t('Remove download {story}', { story: title })}
          onClick={() => remove(episode)}
        >
          <Trash2 size={18} />
        </IconButton>
      ) : null}
      {!busy && !installed && (
        <IconButton
          disabled={!canDownload}
          label={t(
            job?.status === 'failed'
              ? 'Retry download {story}'
              : 'Download {story}',
            { story: title },
          )}
          onClick={() => start([episode])}
        >
          {job?.status === 'failed' ? (
            <RotateCw size={18} />
          ) : (
            <Download size={18} />
          )}
        </IconButton>
      )}
    </article>
  );
});
