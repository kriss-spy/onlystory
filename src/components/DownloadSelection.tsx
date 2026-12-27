import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ListChecks, CircleOff, Clock3, Download, X } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { useLocalLibrary } from '../hooks';
import { transferFraction } from '../download-status';
import { useI18n } from '../i18n';
import type { Episode } from '../model';
import { isInstalled, useStore } from '../store';
import {
  hasOnlineSource,
  isBaImport,
  needsFurtherReverseEngineering,
} from '../downloads/providers';
import { formatBytes, IconButton } from './Primitives';
import {
  estimateDownloads,
  type DownloadEstimate,
} from '../downloads/estimate';

const Context = createContext<{
  selecting: boolean;
  selected: Set<string>;
  start: (episodes: Episode[]) => void;
  supported: (episode: Episode) => boolean;
  eligible: (episode: Episode) => boolean;
  toggle: (episodes: Episode[]) => void;
  press: () => void;
  close: () => void;
  estimate?: DownloadEstimate;
  estimating?: boolean;
}>({
  selecting: false,
  selected: new Set(),
  start: () => {},
  supported: () => false,
  eligible: () => false,
  toggle: () => {},
  press: () => {},
  close: () => {},
});

export const useDownloadSelection = () => useContext(Context);

export function DownloadSelectionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { t } = useI18n();
  const { data, transfers, download } = useStore();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Map<string, Episode>>(new Map());
  const [estimate, setEstimate] = useState<DownloadEstimate>();
  const [estimating, setEstimating] = useState(false);
  const originalFolder = useRef<HTMLInputElement>(null);
  const pendingImports = useRef<Episode[]>([]);
  const localLibrary = useLocalLibrary();
  const supported = useCallback(
    (episode: Episode) =>
      episode.origin !== 'game' ||
      hasOnlineSource(episode) ||
      localLibrary === true,
    [localLibrary],
  );
  const eligible = (episode: Episode) =>
    supported(episode) &&
    !isInstalled(data, episode) &&
    transfers[episode.id]?.status !== 'downloading';
  const close = () => {
    setSelecting(false);
    setSelected(new Map());
  };
  const start = (requested: Episode[], batch = false) => {
    const episodes = requested.filter(eligible);
    if (!episodes.length) return;
    if (
      !window.onlystoryDesktop &&
      (batch || episodes.length > 1) &&
      episodes.some(isBaImport)
    ) {
      pendingImports.current = episodes;
      originalFolder.current?.click();
      return;
    }
    close();
    for (const episode of episodes) download(episode);
  };
  useEffect(() => {
    if (!selecting || !selected.size) {
      setEstimate(undefined);
      setEstimating(false);
      return;
    }
    const controller = new AbortController();
    setEstimating(true);
    void estimateDownloads(
      [...selected.values()],
      controller.signal,
      data.preferences,
    )
      .then((value) => {
        if (!controller.signal.aborted) setEstimate(value);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setEstimating(false);
      });
    return () => controller.abort();
  }, [selecting, selected, data.installed, data.preferences]);
  useEffect(() => {
    if (!selecting) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !document.querySelector('[role="dialog"]')
      ) {
        setSelecting(false);
        setSelected(new Map());
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [selecting]);
  return (
    <Context.Provider
      value={{
        selecting,
        selected: new Set(selected.keys()),
        eligible,
        supported,
        close,
        estimate,
        estimating,
        toggle: (episodes) => {
          const available = episodes.filter(eligible);
          setSelected((previous) => {
            const next = new Map(previous);
            const remove = available.every((episode) => next.has(episode.id));
            for (const episode of available) {
              if (remove) next.delete(episode.id);
              else next.set(episode.id, episode);
            }
            return next;
          });
        },
        press: () => {
          if (!selecting) {
            setSelecting(true);
            return;
          }
          start([...selected.values()], true);
        },
        start,
      }}
    >
      {children}
      <input
        ref={(input) => {
          originalFolder.current = input;
          input?.setAttribute('webkitdirectory', '');
        }}
        className="sr-only"
        type="file"
        multiple
        tabIndex={-1}
        aria-label={t('Choose original folder for selected BA stories')}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          if (!files.length) return;
          const episodes = pendingImports.current.filter(eligible);
          pendingImports.current = [];
          close();
          for (const episode of episodes)
            download(episode, isBaImport(episode) ? files : undefined);
          event.target.value = '';
        }}
      />
    </Context.Provider>
  );
}

export function DownloadNav() {
  const { t } = useI18n();
  const { transfers } = useStore();
  const active = Object.values(transfers).filter(
    (t) => t.status === 'downloading',
  );

  // Include completed transfers in the current batch so finishing a story cannot reset progress.
  const [batch, setBatch] = useState<string[]>([]);
  useEffect(() => {
    if (!active.length) return;
    setBatch((previous) => {
      const continuing = previous.some(
        (id) => transfers[id]?.status === 'downloading',
      );
      const next = new Set(continuing ? previous : []);
      for (const transfer of active) next.add(transfer.episodeId);
      return next.size === previous.length &&
        previous.every((id) => next.has(id))
        ? previous
        : [...next];
    });
  }, [transfers]);
  const tasks = [...new Set([...batch, ...active.map((t) => t.episodeId)])]
    .map((id) => transfers[id])
    .filter(
      (job) => job?.status === 'downloading' || job?.status === 'complete',
    );
  const fraction = tasks.length
    ? tasks.reduce((sum, job) => sum + transferFraction(job), 0) / tasks.length
    : 0;
  const percent = Math.round(fraction * 100);
  const status = t(
    active.length === 1
      ? 'Downloading 1 story · {percent}%'
      : 'Downloading {count} stories · {percent}%',
    { count: active.length, percent },
  );
  return (
    <NavLink
      to="/downloads"
      aria-label={t('Downloads')}
      title={active.length ? status : t('Downloads')}
    >
      <Download size={17} />
      {t('Downloads')}
      {active.length > 0 && (
        <span
          className="transfer-meter"
          role="progressbar"
          aria-label={t('Download progress')}
          aria-valuetext={status}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          {active.length} · {percent}%
        </span>
      )}
    </NavLink>
  );
}

export function DownloadSelectionButton() {
  const selection = useDownloadSelection();
  const { t } = useI18n();
  const count = selection.selected.size;
  if (!selection.selecting)
    return (
      <button
        className="select-stories"
        aria-label={t('Select stories to download')}
        onClick={selection.press}
      >
        <ListChecks size={17} />
        {t('Select')}
      </button>
    );
  return (
    <div className="batch-actions">
      {selection.selecting && selection.selected.size > 0 ? (
        <small
          className="download-selection-size"
          role="status"
          title={
            selection.estimate?.originals
              ? t(
                  'Original input bytes needed after shared output reuse. Native source-file caches may reduce these further. Converted storage size can differ.',
                )
              : t(
                  'Unique source bytes missing from this device. Shared files count once. Download integrity is checked during installation.',
                )
          }
        >
          {selection.estimate
            ? t('{value0}{value1} new{value2}{value3}', {
                value0: selection.estimate.originals ? t('Up to ') : '',
                value1: formatBytes(selection.estimate.bytes),
                value2: selection.estimate.reusedBytes
                  ? t(' · {bytes} reused', {
                      bytes: formatBytes(selection.estimate.reusedBytes),
                    })
                  : '',
                value3: selection.estimate.unknownFiles
                  ? t(' + unmeasured files')
                  : '',
              })
            : selection.estimating
              ? t('Checking size…')
              : t('Size unavailable')}
          {selection.estimating && selection.estimate ? (
            <span className="sr-only">{t('Updating size estimate')}</span>
          ) : null}
        </small>
      ) : null}
      <button
        className="primary-button"
        aria-label={t('Download selected stories ({count})', { count })}
        disabled={!count}
        onClick={selection.press}
      >
        <Download size={16} />
        {t('Download ({count})', { count })}
      </button>
      <IconButton
        label={t('Cancel download selection')}
        onClick={selection.close}
      >
        <X size={16} />
      </IconButton>
    </div>
  );
}

export function DownloadCheckbox({
  episodes,
  label,
}: {
  episodes: Episode[];
  label: string;
}) {
  const { selecting, selected, eligible, toggle } = useDownloadSelection();
  if (!selecting) return null;
  const available = episodes.filter(eligible);
  const count = available.filter((episode) => selected.has(episode.id)).length;
  return (
    <input
      className="download-selection-checkbox"
      type="checkbox"
      aria-label={label}
      disabled={!available.length}
      checked={!!available.length && count === available.length}
      ref={(node) => {
        if (node) node.indeterminate = count > 0 && count < available.length;
      }}
      onChange={() => toggle(episodes)}
    />
  );
}

export function DownloadSupportNotice({ episodes }: { episodes: Episode[] }) {
  const { t } = useI18n();
  const { selecting, supported } = useDownloadSelection();
  if (!selecting) return null;
  const unsupported = episodes.filter((episode) => !supported(episode)).length;
  if (!unsupported) return null;
  const needsResearch = episodes.filter(needsFurtherReverseEngineering).length;
  return (
    <span
      className="download-unsupported"
      data-all-unsupported={unsupported === episodes.length}
      title={
        needsResearch
          ? t(
              'Downloading these stories needs further reverse engineering of the original sources.',
            )
          : t(
              'Original sources still need verification or a downloader implementation.',
            )
      }
    >
      {needsResearch ? (
        <CircleOff size={13} aria-hidden="true" />
      ) : (
        <Clock3 size={13} aria-hidden="true" />
      )}
      {needsResearch
        ? needsResearch === episodes.length
          ? t('Unsupported')
          : t('{value0} unsupported', { value0: needsResearch })
        : t('Downloader pending')}
    </span>
  );
}
