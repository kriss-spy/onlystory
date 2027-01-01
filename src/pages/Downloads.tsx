import { installationFiles } from '../downloads/pjsk-inventory';
import { android } from '../android';
import { openMediaCache } from '../media-cache.mjs';
import { StoryLimitations } from '../components/StoryLimitations';
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  downloadError,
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
import { normalizeSearch } from '../search';
import { responseBytes } from '../media-storage';
import { gamePreferences, passageUrl, startSave, type Episode } from '../model';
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
  const jobs = Object.values(transfers);
  const active = jobs.filter((job) => job.status === 'downloading');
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
          <Queue
            active={active}
            history={jobs.filter((job) => job.status !== 'downloading')}
          />
        )}
      </div>
    </main>
  );
}

function Queue({
  active,
  history,
}: {
  active: Transfer[];
  history: Transfer[];
}) {
  const { t } = useI18n();
  const { data, cancel, userCatalog } = useStore();
  const { supported, start } = useDownloadSelection();
  // Retry must use the current selection's eligibility check, even when
  // progress elsewhere in the queue didn't change the rendered history.
  const latestStart = useRef(start);
  useLayoutEffect(() => {
    latestStart.current = start;
  }, [start]);
  const options = useMemo(
    () => ({
      data,
      cancel,
      userCatalog,
      supported,
      start: (episodes: Episode[]) => latestStart.current(episodes),
    }),
    [data, cancel, userCatalog, supported],
  );
  return (
    <>
      {!active.length && !history.length && (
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
      )}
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
          <TransferGroups jobs={active} options={options} />
        </section>
      )}
      <History jobs={history} options={options} />
    </>
  );
}

type QueueOptions = Pick<
  ReturnType<typeof useStore>,
  'data' | 'cancel' | 'userCatalog'
> &
  Pick<ReturnType<typeof useDownloadSelection>, 'supported' | 'start'>;
type GroupProps<T = Transfer> = { jobs: T[]; options: QueueOptions };

// The store replaces changed transfers. Order matters for jobs with equal
// finish times, and a search can keep a whole group's rows unchanged.
function sameJobs<T>(prev: GroupProps<T>, next: GroupProps<T>) {
  return (
    prev.options === next.options &&
    prev.jobs.length === next.jobs.length &&
    prev.jobs.every((job, i) => job === next.jobs[i])
  );
}

const History = memo(function History({ jobs, options }: GroupProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const history = useMemo(
    () => [...jobs].sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)),
    [jobs],
  );
  if (!history.length) return null;
  return (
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
      <TransferGroups jobs={history} query={query} options={options} />
    </section>
  );
}, sameJobs);

function TransferGroups({
  jobs,
  options,
  query = '',
}: GroupProps & { query?: string }) {
  const { t } = useI18n();
  const { data, userCatalog } = options;
  const rows = useMemo(
    () =>
      jobs.map((job) => {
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
        return { key, groupTitle, episode, job, title };
      }),
    [jobs, data.preferences, userCatalog, t],
  );
  const searching = !!query;
  const searchText = useMemo(() => {
    if (!searching) return null;
    return rows.map(({ groupTitle, title, episode }) => {
      const values = [groupTitle, title];
      if (episode)
        values.push(
          gameById(episode.game)?.name ?? '',
          ...titleSearchValues(episode),
        );
      return normalizeSearch(values.filter(Boolean).join(' '));
    });
  }, [rows, searching]);
  const terms = normalizeSearch(query).split(' ');
  // Filter before grouping: the newest matching job sets each group's order.
  const groups = new Map<string, typeof rows>();
  rows.forEach((row, i) => {
    if (searchText && !terms.every((term) => searchText[i].includes(term)))
      return;
    const group = groups.get(row.key);
    if (group) group.push(row);
    else groups.set(row.key, [row]);
  });
  if (!groups.size) return <EmptyState title={t('No matching episodes')} />;
  return (
    <div className="download-queue">
      {[...groups].map(([key, group]) => (
        <TransferGroup key={key} jobs={group} options={options} />
      ))}
    </div>
  );
}

type QueueRow = {
  groupTitle: string;
  job: Transfer;
  episode?: Episode;
  title: string;
};

const TransferGroup = memo(function TransferGroup({
  jobs,
  options,
}: GroupProps<QueueRow>) {
  const { t } = useI18n();
  return (
    <details open>
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        <span>{jobs[0].groupTitle}</span>
        <small>
          {jobs.length === 1
            ? t('1 story')
            : t('{count} stories', { count: jobs.length })}
        </small>
      </summary>
      <ul>
        {jobs.map((row) => (
          <TransferRow key={row.job.episodeId} row={row} options={options} />
        ))}
      </ul>
    </details>
  );
}, sameJobs);

function TransferRow({
  row,
  options,
}: {
  row: QueueRow;
  options: QueueOptions;
}) {
  const { job, episode, title } = row;
  const { t } = useI18n();
  const { data, cancel, supported, start } = options;
  // These first two branches already exclude active and installed jobs.
  // For remaining rows, source support is the last eligibility condition.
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
    <li>
      <strong>
        {title} {episode && <StoryLimitations data={data} episode={episode} />}
      </strong>
      <div className="download-queue-status">
        <span className={job.status === 'failed' ? 'error-text' : ''}>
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
        ) : episode && supported(episode) ? (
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
        <p className="error-text">{downloadError(job.error, t)}</p>
      )}
      {job.status === 'complete' && !installed && (
        <small>
          {t('Files removed or unavailable for the current voice settings.')}
        </small>
      )}
    </li>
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
    originals?: number;
    collections?: [string, number][];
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
      if (android) {
        // A single metadata scan avoids opening every movie to measure it.
        const [{ sizes }, originals] = await Promise.all([
          android.listMedia(),
          android.storage(),
        ]);
        if (!active) return;
        const groups = new Map<string, Set<string>>();
        const library = await openMediaCache();
        for (const [id, installation] of Object.entries(installations ?? {})) {
          const episode = episodeById(id);
          const event = episode && eventForEpisode(episode);
          if (!event || !episode) continue;
          const title =
            gameById(event.game)?.shortName +
            ' · ' +
            collectionTitle(
              event,
              gamePreferences(data.preferences, episode.game).catalogLocale,
            );
          const paths = groups.get(title) ?? new Set<string>();
          for (const path of await installationFiles(
            library,
            id,
            installation.files,
          ))
            paths.add(new URL(path, location.href).href);
          groups.set(title, paths);
        }
        const collections = [...groups]
          .map(([title, paths]): [string, number] => [
            title,
            [...paths].reduce((n, key) => n + (sizes[key] ?? 0), 0),
          ])
          .sort((a, b) => b[1] - a[1]);
        setStorage({
          bytes: Object.values(sizes).reduce((a, b) => a + b, 0),
          originals: originals.bytes,
          collections,
        });
        return;
      }
      const cache = await openMediaCache();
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
            {!!storage.collections?.length && (
              <details>
                <summary>{t('Media by collection')}</summary>
                <p className="field-note">
                  {t(
                    'Shared files count once in each collection that uses them.',
                  )}
                </p>
                {storage.collections.map(([title, bytes]) => (
                  <p key={title}>
                    {title} · {formatSize(bytes)}
                  </p>
                ))}
              </details>
            )}
            {!!storage.originals && (
              <button
                disabled={downloading}
                onClick={async () => {
                  try {
                    await android?.clearOriginals();
                    setRevision((old) => old + 1);
                  } catch {
                    setStorage(null);
                  }
                }}
              >
                {t('Clear original files')} · {formatSize(storage.originals)}
              </button>
            )}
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
