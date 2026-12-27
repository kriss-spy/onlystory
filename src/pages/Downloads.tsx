import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import {
  BookOpen,
  ChevronRight,
  Download,
  HardDrive,
  List,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import { useDownloadSelection } from '../components/DownloadSelection';
import { DynamicLibrarySettings } from '../components/DynamicLibrarySettings';
import { EmptyState, formatBytes } from '../components/Primitives';
import { episodeById, eventForEpisode, gameById } from '../content';
import {
  HISTORY_KEY,
  restoreTransfers,
  transferFraction,
} from '../download-status';
import { useI18n } from '../i18n';
import {
  collectionTitle,
  episodeTitle,
  titleSearchValues,
} from '../localized-titles';
import { matchesSearch } from '../search';
import { MEDIA_CACHE, responseBytes } from '../media-storage';
import { gamePreferences, passageUrl, startSave } from '../model';
import { isInstalled, useStore, type Transfer } from '../store';
import { ManagePage } from './Manage';
import '../downloads-hub.css';

const DownloadPage = lazy(() => import('./Download'));

export function DownloadsPage() {
  const { t } = useI18n();
  const location = useLocation();
  const pathname = location.pathname.replace(/\/+$/, '');
  const { episode } = useParams();
  const { transfers, data } = useStore();
  const active = Object.values(transfers).filter(
    (job) => job.status === 'downloading',
  );
  const installed = Object.values(data.installed).filter(Boolean).length;
  if (pathname === '/manage') {
    const params = new URLSearchParams(location.search);
    params.set('view', 'all');
    return <Navigate replace to={`/downloads/installed?${params}`} />;
  }
  const tab = pathname.endsWith('/storage')
    ? 'storage'
    : pathname.endsWith('/installed')
      ? 'installed'
      : 'queue';
  return (
    <main className="page downloads-hub" aria-labelledby="downloads-title">
      <header className="downloads-heading">
        <h1 id="downloads-title">{t('Downloads')}</h1>
        <nav aria-label={t('Downloads')}>
          <Link
            to="/downloads"
            aria-label={t('Queue')}
            aria-current={tab === 'queue' ? 'page' : undefined}
          >
            <List size={16} />
            {t('Queue')}
            {active.length > 0 && <small>{active.length}</small>}
          </Link>
          <Link
            to="/downloads/installed"
            aria-label={t('Installed')}
            aria-current={tab === 'installed' ? 'page' : undefined}
          >
            <Download size={16} />
            {t('Installed')}
            <small>{installed}</small>
          </Link>
          <Link
            to="/downloads/storage"
            aria-current={tab === 'storage' ? 'page' : undefined}
          >
            <HardDrive size={16} />
            {t('Storage')}
          </Link>
        </nav>
      </header>
      <div className="downloads-content" key={pathname}>
        {episode ? (
          <Suspense fallback={<p role="status">{t('Loading download…')}</p>}>
            <DownloadPage />
          </Suspense>
        ) : tab === 'storage' ? (
          <div className="storage-sections">
            <StorageUsage />
            <DynamicLibrarySettings />
          </div>
        ) : tab === 'installed' ? (
          <ManagePage />
        ) : (
          <Queue active={active} />
        )}
      </div>
    </main>
  );
}

function Queue({ active }: { active: Transfer[] }) {
  const { t } = useI18n();
  const { transfers, cancel } = useStore();
  const [query, setQuery] = useState('');
  const history = Object.values(transfers)
    .filter((job) => job.status !== 'downloading')
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  if (!active.length && !history.length)
    return (
      <EmptyState
        title={t('No downloads yet')}
        action={
          <Link className="button primary-button" to="/">
            {t('Browse catalog')}
          </Link>
        }
      >
        {t('Choose Download on an event or story to see its progress here.')}
      </EmptyState>
    );
  return (
    <>
      {active.length > 0 && (
        <section>
          <header className="queue-heading">
            <h2>
              {t('Downloading')} · {active.length}
            </h2>
            {active.length > 1 && (
              <button
                onClick={() => active.forEach((job) => cancel(job.episodeId))}
              >
                <X size={15} />
                {t('Cancel downloads')}
              </button>
            )}
          </header>
          <TransferGroups jobs={active} />
        </section>
      )}
      {history.length > 0 && (
        <section>
          <header className="queue-heading">
            <h2>{t('Download history')}</h2>
            {(history.length > 8 || query) && (
              <label className="search-field">
                <Search size={16} />
                <input
                  type="search"
                  aria-label={t('Search downloads')}
                  placeholder={t('Find an episode or game…')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
            )}
          </header>
          <TransferGroups jobs={history} query={query} />
        </section>
      )}
    </>
  );
}

function TransferGroups({
  jobs,
  query = '',
}: {
  jobs: Transfer[];
  query?: string;
}) {
  const { t } = useI18n();
  const { data, cancel } = useStore();
  const { eligible, start } = useDownloadSelection();
  const groups = new Map<
    string,
    { title: string; jobs: { job: Transfer; title: string }[] }
  >();
  for (const job of jobs) {
    const episode = episodeById(job.episodeId);
    const event = episode && eventForEpisode(episode);
    const key = event ? `${event.game}:${event.id}` : 'other';
    const locale = episode
      ? gamePreferences(data.preferences, episode.game).catalogLocale
      : data.preferences.catalogLocale;
    const groupTitle = event
      ? `${gameById(event.game)?.shortName} · ${collectionTitle(event, locale)}`
      : t('Other stories');
    const title = episode ? episodeTitle(episode, locale) : job.episodeId;
    if (
      query &&
      !matchesSearch(query, [
        groupTitle,
        title,
        ...(episode
          ? [gameById(episode.game)?.name, ...titleSearchValues(episode)]
          : []),
      ])
    )
      continue;
    if (!groups.has(key)) groups.set(key, { title: groupTitle, jobs: [] });
    groups.get(key)!.jobs.push({ job, title });
  }
  if (!groups.size) return <EmptyState title={t('No matching episodes')} />;
  return (
    <div className="download-queue">
      {[...groups].map(([key, group]) => (
        <details key={key} open>
          <summary>
            <ChevronRight size={16} aria-hidden="true" />
            <span>{group.title}</span>
            <small>
              {group.jobs.length === 1
                ? t('1 story')
                : t('{count} stories', { count: group.jobs.length })}
            </small>
          </summary>
          <ul>
            {group.jobs.map(({ job, title }) => {
              const episode = episodeById(job.episodeId);
              const busy = job.status === 'downloading';
              const installed = episode && isInstalled(data, episode);
              const status =
                job.status === 'complete'
                  ? t('Downloaded')
                  : job.status === 'failed'
                    ? t('Failed')
                    : job.status === 'canceled'
                      ? t('Canceled')
                      : t('Downloading');
              const known = job.fraction != null || !!job.filesTotal;
              return (
                <li key={job.episodeId}>
                  <strong>{title}</strong>
                  <div className="download-queue-status">
                    <span
                      className={job.status === 'failed' ? 'error-text' : ''}
                    >
                      {status}
                      {busy &&
                        known &&
                        t(' · {value0}%', {
                          value0: Math.round(transferFraction(job) * 100),
                        })}
                    </span>
                    {busy ? (
                      <button
                        aria-label={t('Cancel download')}
                        onClick={() => cancel(job.episodeId)}
                      >
                        <X size={14} />
                        {t('Cancel')}
                      </button>
                    ) : episode && installed ? (
                      <Link
                        className="button"
                        to={passageUrl(
                          episode,
                          data.saves[episode.id] ?? startSave(episode),
                        )}
                      >
                        <BookOpen size={14} />
                        {t('Read story')}
                      </Link>
                    ) : episode && eligible(episode) ? (
                      <button onClick={() => start([episode])}>
                        {job.status === 'complete' ? (
                          <Download size={14} />
                        ) : (
                          <RotateCw size={14} />
                        )}
                        {job.status === 'complete' ? t('Download') : t('Retry')}
                      </button>
                    ) : null}
                  </div>
                  {busy && (
                    <>
                      <progress
                        aria-label={t('Download progress for {title}', {
                          title,
                        })}
                        max={1}
                        value={known ? transferFraction(job) : undefined}
                      />
                      <small>
                        {job.message && job.message !== 'Downloading'
                          ? `${t(job.message)} · `
                          : null}
                        {formatBytes(job.bytes)}
                        {job.filesTotal
                          ? t(' · {done} / {total} files', {
                              done: job.filesDone ?? 0,
                              total: job.filesTotal,
                            })
                          : ''}
                      </small>
                    </>
                  )}
                  {job.error && job.status === 'failed' && (
                    <p className="error-text">{job.error}</p>
                  )}
                  {job.status === 'complete' && !installed && (
                    <small>
                      {t(
                        'Files removed or unavailable for the current voice settings.',
                      )}
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </div>
  );
}

function StorageUsage() {
  const { t, locale } = useI18n();
  const { data, transfers } = useStore();
  const formatSize = (bytes: number) =>
    bytes < 1e9
      ? formatBytes(bytes)
      : new Intl.NumberFormat(locale, {
          style: 'unit',
          unit: 'gigabyte',
          maximumFractionDigits: 1,
        }).format(bytes / 1e9);
  const [storage, setStorage] = useState<{
    bytes: number;
    quota?: number;
    usage?: number;
  } | null>();
  const [revision, setRevision] = useState(0);
  const { installed, installations } = data;
  const [inventory, setInventory] = useState({ installed, installations });
  // Other tabs send the entire profile with every save. Compare just the
  // inventory when its references change. Keep the latest references so we
  // can release the old profile and leave an unchanged scan in flight.
  if (
    inventory.installed !== installed ||
    inventory.installations !== installations
  ) {
    setInventory({ installed, installations });
    // Let the next snapshot retry a failed check even if the inventory matches.
    if (
      storage === null ||
      !sameEntries(inventory.installed, installed) ||
      !sameEntries(
        inventory.installations,
        installations,
        (a, b) =>
          a.repairPending === b.repairPending &&
          sameList(a.files, b.files) &&
          sameList(a.voices, b.voices) &&
          sameList(a.variants, b.variants),
      )
    )
      setRevision((old) => old + 1);
  }
  const downloading = Object.values(transfers).some(
    (job) => job.status === 'downloading',
  );
  useEffect(() => {
    const refresh = () => setRevision((old) => old + 1);
    // A remote repair or partial download can replace bytes in place.
    const transferFinished = (event: StorageEvent) => {
      if (
        event.key?.startsWith(`${HISTORY_KEY}:`) &&
        Object.keys(restoreTransfers(event.newValue)).length
      )
        refresh();
    };
    window.addEventListener('onlystory:storage-changed', refresh);
    window.addEventListener('storage', transferFinished);
    return () => {
      window.removeEventListener('onlystory:storage-changed', refresh);
      window.removeEventListener('storage', transferFinished);
    };
  }, []);
  useEffect(() => {
    let active = true;
    void (async () => {
      const cache = await caches.open(MEDIA_CACHE);
      let bytes = 0;
      for (const key of await cache.keys()) {
        if (!active) return;
        const response = await cache.match(key);
        if (response) bytes += await responseBytes(response);
      }
      const estimate = await navigator.storage?.estimate?.();
      if (active)
        setStorage({ bytes, quota: estimate?.quota, usage: estimate?.usage });
    })().catch(() => {
      if (active) setStorage(null);
    });
    return () => {
      active = false;
    };
  }, [downloading, revision]);
  return (
    <section className="storage-usage">
      <HardDrive size={22} />
      <div role="status">
        {storage ? (
          <>
            <h2>
              {t('{size} cached media', { size: formatSize(storage.bytes) })}
            </h2>
            {storage.quota !== undefined && storage.usage !== undefined && (
              <p className="field-note">
                {t('{size} estimated browser space available', {
                  size: formatSize(Math.max(0, storage.quota - storage.usage)),
                })}
              </p>
            )}
          </>
        ) : storage === null ? (
          t('Size unavailable')
        ) : (
          t('Checking size…')
        )}
      </div>
      <Link className="button" to="/downloads/installed">
        {t('Manage episode downloads')}
      </Link>
    </section>
  );
}

function sameEntries<T>(
  previous: Record<string, T> = {},
  next: Record<string, T> = {},
  equal: (a: T, b: T) => boolean = Object.is,
) {
  if (previous === next) return true;
  const ids = Object.keys(previous);
  return (
    ids.length === Object.keys(next).length &&
    ids.every((id) => Object.hasOwn(next, id) && equal(previous[id], next[id]))
  );
}

function sameList(a?: string[], b?: string[]) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.length === b.length &&
      a.every((item, i) => item === b[i]))
  );
}
