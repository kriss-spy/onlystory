import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link } from 'react-router-dom';
import {
  FolderOpen,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isNetworkFailure } from '../download-status';
import { useI18n } from '../i18n';
import { Panel } from './Primitives';
import { normalizeSearch } from '../search';
import { titleSearchValues } from '../localized-titles';
import { useStore } from '../store';
import { groupStoryEvents, eventUrl, type StoryEvent } from '../catalog';
import type { Episode } from '../model';
import { gameById } from '../content';
import { discoverAndImportBaLocalFolder } from '../downloads/ba-live';
import { hasBaLibraryServer } from '../downloads/ba-library-server';
import {
  cancelCatalogSync,
  catalogSyncSummary,
  isBaSnapshot,
} from '../downloads/startup-sync';
import {
  getActiveBaEndpoint,
  getActiveBaSchema,
  getBaConfigSnapshot,
  importBaConfigFromUrl,
  importCustomBaEndpoint,
  importCustomBaSchema,
  resetBaConfig,
  subscribeBaConfig,
  type BaRegion,
} from '../downloads/ba-config';

export function DynamicLibrarySettings() {
  const { t, locale } = useI18n();
  const {
    data,
    preferences,
    userCatalog,
    catalogSync,
    checkForCatalogUpdates,
    removeDiscovered,
    notify,
  } = useStore();
  useSyncExternalStore(subscribeBaConfig, getBaConfigSnapshot);

  const desktop = typeof window !== 'undefined' && !!window.onlystoryDesktop;
  const [baServer, setBaServer] = useState<boolean>();
  useEffect(() => {
    if (desktop) return;
    let active = true;
    void hasBaLibraryServer().then((available) => {
      if (active) setBaServer(available);
    });
    return () => {
      active = false;
    };
  }, [desktop]);
  const baSupported = desktop || baServer;

  const [localBusy, setLocalBusy] = useState(false);
  const [localStatus, setLocalStatus] = useState('');
  const [localError, setLocalError] = useState('');

  const isSyncing = catalogSync.status === 'syncing';
  const failedSyncs = (['pjsk', 'ba', 'gfl1'] as const).filter((game) =>
    isNetworkFailure(catalogSync.games[game].error),
  );
  const pjskBusy = catalogSync.games.pjsk.status === 'syncing';
  const baBusy = catalogSync.games.ba.status === 'syncing';
  const gfl1Busy = catalogSync.games.gfl1.status === 'syncing';

  const [configRegion, setConfigRegion] = useState<BaRegion>(
    userCatalog.syncState.ba?.region ?? 'jp',
  );
  const [configUrl, setConfigUrl] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const [configStatus, setConfigStatus] = useState('');
  const [configError, setConfigError] = useState('');

  const baFolderInput = useRef<HTMLInputElement>(null);
  const baFilesInput = useRef<HTMLInputElement>(null);
  const schemaFileInput = useRef<HTMLInputElement>(null);
  const endpointFileInput = useRef<HTMLInputElement>(null);

  const [removal, setRemoval] = useState<DiscoveredRemoval>();
  // Panel restores focus after the dialog closes and removal has been cleared.
  const removalTrigger = useRef<HTMLButtonElement>(null);
  const requestRemoval = useCallback((request: DiscoveredRemoval) => {
    removalTrigger.current = request.trigger;
    setRemoval(request);
  }, []);

  const activeSchema = getActiveBaSchema(configRegion);
  const activeEndpoint = getActiveBaEndpoint(configRegion);

  const formatTimestamp = (iso?: string) => {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString(locale);
    } catch {
      return iso;
    }
  };

  const handleBaLocalFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const files = Array.from(fileList);
    setLocalBusy(true);
    setLocalError('');
    setLocalStatus(t('Scanning selected Blue Archive folder…'));
    try {
      const result = await discoverAndImportBaLocalFolder(files, {
        region: configRegion,
        onProgress: (msg) => setLocalStatus(t(msg)),
      });
      const message =
        result.discoveredEpisodes > 0
          ? t('Discovered {count} Blue Archive stories from local files.', {
              count: result.discoveredEpisodes,
            })
          : t('No new Blue Archive stories found in the selected files.');
      setLocalStatus(message);
      notify(message);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t('Could not read Blue Archive files.');
      setLocalError(message);
      setLocalStatus('');
    } finally {
      setLocalBusy(false);
    }
  };

  const handleImportJsonFile = async (
    file: File | undefined,
    kind: 'schema' | 'endpoint',
  ) => {
    if (!file) return;
    setConfigError('');
    setConfigStatus('');
    try {
      const parsed = JSON.parse(await file.text());
      if (kind === 'schema') {
        const schema = importCustomBaSchema(configRegion, parsed, file.name);
        setConfigStatus(
          t('Loaded custom BA schema ({version}).', {
            version: schema.gameVersion,
          }),
        );
      } else {
        const endpoint = importCustomBaEndpoint(parsed, file.name);
        setConfigStatus(
          t('Loaded custom BA endpoint config ({label}).', {
            label: endpoint.label,
          }),
        );
      }
    } catch (error) {
      setConfigError(
        error instanceof Error
          ? error.message
          : t('The configuration file is invalid.'),
      );
    }
  };

  const handleImportUrl = async (kind: 'schema' | 'endpoint') => {
    if (!configUrl.trim()) return;
    setConfigBusy(true);
    setConfigError('');
    setConfigStatus('');
    try {
      const res = await importBaConfigFromUrl(
        configUrl.trim(),
        kind,
        configRegion,
      );
      setConfigUrl('');
      setConfigStatus(
        kind === 'schema'
          ? t('Loaded custom BA schema ({version}).', {
              version: (res as { gameVersion: string }).gameVersion,
            })
          : t('Loaded custom BA endpoint config ({label}).', {
              label: (res as { label: string }).label,
            }),
      );
    } catch (error) {
      setConfigError(
        error instanceof Error
          ? error.message
          : t('Could not load configuration from URL.'),
      );
    } finally {
      setConfigBusy(false);
    }
  };

  const pjskLastSynced =
    catalogSync.games.pjsk.lastSyncedAt ??
    userCatalog.syncState.pjsk?.lastSyncedAt;
  const baLastSynced =
    catalogSync.games.ba.lastSyncedAt ?? userCatalog.syncState.ba?.lastSyncedAt;
  const baVersion =
    catalogSync.games.ba.version ?? userCatalog.syncState.ba?.version;
  const gfl1LastSynced =
    catalogSync.games.gfl1.lastSyncedAt ??
    userCatalog.syncState.gfl1?.lastSyncedAt;

  const liveSyncSummary = catalogSyncSummary(catalogSync, t);

  return (
    <>
      <section aria-labelledby="live-discovery-heading">
        <h3 id="live-discovery-heading">{t('Live story discovery')}</h3>
        <p className="field-note">
          {t(
            'Discover newly released stories directly from official catalogs without waiting for an app update.',
          )}
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={data.preferences.autoSyncOnStartup !== false}
            onChange={(e) =>
              preferences({ autoSyncOnStartup: e.target.checked })
            }
          />
          {t('Sync story catalog on startup')}
        </label>
        <div className="button-row">
          <button
            type="button"
            className="primary-button"
            disabled={isSyncing}
            onClick={() =>
              void checkForCatalogUpdates({ baRegion: configRegion })
            }
          >
            <RefreshCw
              size={16}
              className={isSyncing ? 'sync-spin' : undefined}
              aria-hidden="true"
            />
            {isSyncing ? t('Checking for updates…') : t('Check for updates')}
          </button>
          {isSyncing ? (
            <button type="button" onClick={() => cancelCatalogSync()}>
              <X size={15} aria-hidden="true" />
              {t('Cancel')}
            </button>
          ) : null}
          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void checkForCatalogUpdates({ games: ['pjsk'] })}
          >
            <RefreshCw
              size={15}
              className={pjskBusy ? 'sync-spin' : undefined}
              aria-hidden="true"
            />
            {pjskBusy ? t('Syncing Project SEKAI…') : t('Sync Project SEKAI')}
          </button>
          <button
            type="button"
            disabled={isSyncing || !baSupported}
            aria-busy={baSupported === undefined || baBusy}
            aria-describedby={
              baSupported === false ? 'ba-sync-unavailable' : undefined
            }
            onClick={() =>
              void checkForCatalogUpdates({
                games: ['ba'],
                baRegion: configRegion,
              })
            }
          >
            <RefreshCw
              size={15}
              className={baBusy ? 'sync-spin' : undefined}
              aria-hidden="true"
            />
            {baBusy ? t('Syncing Blue Archive…') : t('Sync Blue Archive')}
          </button>
          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void checkForCatalogUpdates({ games: ['gfl1'] })}
          >
            <RefreshCw
              size={15}
              className={gfl1Busy ? 'sync-spin' : undefined}
              aria-hidden="true"
            />
            {gfl1Busy ? t('Syncing GFL1…') : t('Sync GFL1')}
          </button>
        </div>
        {liveSyncSummary || catalogSync.lastCheckedAt ? (
          <div className="sync-status-summary" role="status" aria-live="polite">
            {liveSyncSummary ? (
              <p className="field-note">{liveSyncSummary}</p>
            ) : null}
            {catalogSync.lastCheckedAt ? (
              <p className="field-note">
                {t('Last checked: {time}', {
                  time: formatTimestamp(catalogSync.lastCheckedAt),
                })}
              </p>
            ) : null}
            {catalogSync.games.ba.skippedUnchanged &&
            baVersion &&
            !isBaSnapshot(baVersion) ? (
              <p className="field-note">
                {t('Blue Archive unchanged ({version})', {
                  version: baVersion,
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {catalogSync.games.pjsk.error ? (
          <p role="alert" className="error-text">
            {t('Project SEKAI sync error: {error}', {
              error: catalogSync.games.pjsk.error,
            })}
          </p>
        ) : null}
        {catalogSync.games.ba.error ? (
          <p role="alert" className="error-text">
            {t('Blue Archive sync error: {error}', {
              error: catalogSync.games.ba.error,
            })}
          </p>
        ) : null}
        {catalogSync.games.gfl1.error ? (
          <p role="alert" className="error-text">
            {t("Girls' Frontline 1 sync error: {error}", {
              error: catalogSync.games.gfl1.error,
            })}
          </p>
        ) : null}
        {failedSyncs.length > 0 && (
          <div className="button-row">
            <span className="field-note">
              {t(
                'Try another network or connect to a VPN, then retry the sync.',
              )}
            </span>
            <button
              type="button"
              disabled={isSyncing}
              onClick={() =>
                void checkForCatalogUpdates({
                  games: failedSyncs,
                  baRegion: configRegion,
                })
              }
            >
              <RotateCcw size={15} aria-hidden="true" />
              {t('Retry')}
            </button>
          </div>
        )}
        {isBaSnapshot(baVersion) && (
          <p className="field-note">
            {t(
              'This Blue Archive snapshot may omit recent releases. Sync again to check for updates.',
            )}
          </p>
        )}
        {baSupported &&
          (!baLastSynced ||
            configRegion !== userCatalog.syncState.ba?.region) && (
            <p className="field-note">
              {configRegion === 'jp' &&
              activeEndpoint.source === 'bundled' &&
              getActiveBaEndpoint('gl').source === 'bundled'
                ? t(
                    'The first JP sync downloads about 710 MB, including English and Simplified Chinese translations. Media files are separate.',
                  )
                : t(
                    'The first Blue Archive sync downloads a story database (about {size} MB). Media files are separate.',
                    {
                      size:
                        configRegion === 'gl'
                          ? 330
                          : activeEndpoint.source === 'bundled'
                            ? 380
                            : 220,
                    },
                  )}
            </p>
          )}
        {baSupported === false ? (
          <p className="field-note" id="ba-sync-unavailable">
            {t(
              'Blue Archive sync needs the desktop app or an Onlystory library server. You can still import local files below.',
            )}
          </p>
        ) : null}
        {pjskLastSynced ? (
          <p className="field-note">
            {t('Project SEKAI last synced: {time}', {
              time: formatTimestamp(pjskLastSynced),
            })}
          </p>
        ) : null}
        {baLastSynced ? (
          <p className="field-note">
            {t('Blue Archive last synced: {time} ({version})', {
              time: formatTimestamp(baLastSynced),
              version: baVersion ?? '—',
            })}
          </p>
        ) : null}
        {gfl1LastSynced ? (
          <p className="field-note">
            {t("Girls' Frontline 1 last synced: {time}", {
              time: formatTimestamp(gfl1LastSynced),
            })}
          </p>
        ) : null}
        <div className="button-row">
          <button
            type="button"
            disabled={localBusy}
            onClick={() => baFolderInput.current?.click()}
          >
            <FolderOpen size={16} aria-hidden="true" />
            {localBusy ? t('Scanning BA folder…') : t('Import BA local folder')}
          </button>
          <button
            type="button"
            disabled={localBusy}
            onClick={() => baFilesInput.current?.click()}
          >
            <Upload size={16} aria-hidden="true" />
            {t('Choose BA ExcelDB / packs')}
          </button>
        </div>
        <input
          ref={(el) => {
            baFolderInput.current = el;
            el?.setAttribute('webkitdirectory', '');
          }}
          type="file"
          multiple
          hidden
          aria-label={t('Choose Blue Archive local folder')}
          onChange={(e) => {
            void handleBaLocalFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={baFilesInput}
          type="file"
          multiple
          hidden
          aria-label={t('Choose Blue Archive local files')}
          onChange={(e) => {
            void handleBaLocalFiles(e.target.files);
            e.target.value = '';
          }}
        />
        {localStatus ? (
          <p role="status" aria-live="polite" className="field-note">
            {localStatus}
          </p>
        ) : null}
        {localError ? (
          <p role="alert" className="error-text">
            {localError}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="discovered-stories-heading">
        <h3 id="discovered-stories-heading">
          {t('Discovered stories ({count})', {
            count: userCatalog.episodes.length,
          })}
        </h3>
        <DiscoveredStoryList
          episodes={userCatalog.episodes}
          onRemove={requestRemoval}
        />
        <Panel
          variant="dialog"
          open={!!removal}
          title={removal?.title ?? ''}
          onClose={() => setRemoval(undefined)}
          returnFocus={removalTrigger.current}
        >
          <p>
            {t(
              'Remove these stories from the catalog and delete their downloaded media? Reading progress and bookmarks will be kept.',
            )}
          </p>
          <div className="button-row">
            <button onClick={() => setRemoval(undefined)}>{t('Cancel')}</button>
            <button
              onClick={() => {
                if (!removal) return;
                removalTrigger.current = null;
                setRemoval(undefined);
                void removeDiscovered({ episodeIds: removal.episodeIds }).catch(
                  () => notify('Could not remove discovered stories.'),
                );
              }}
            >
              <Trash2 size={15} />
              {t('Remove stories')}
            </button>
          </div>
        </Panel>
      </section>

      <section aria-labelledby="ba-config-heading">
        <details>
          <summary id="ba-config-heading">
            {t('Blue Archive schema & endpoint config')}
          </summary>
          <div className="ba-config-body">
            <label className="setting">
              {t('Region')}
              <select
                aria-label={t('Blue Archive config region')}
                value={configRegion}
                onChange={(e) => setConfigRegion(e.target.value as BaRegion)}
              >
                <option value="jp">JP (Yostar)</option>
                <option value="gl">Global (Nexon)</option>
              </select>
            </label>
            <p className="field-note">
              {t('Active schema: {version} ({source})', {
                version: activeSchema.schema.gameVersion,
                source:
                  activeSchema.source === 'custom' ? t('Custom') : t('Bundled'),
              })}
            </p>
            <p className="field-note">
              {t('Active endpoint: {label} ({source})', {
                label: activeEndpoint.config.label,
                source:
                  activeEndpoint.source === 'custom'
                    ? t('Custom')
                    : t('Bundled'),
              })}
            </p>
            <div className="button-row">
              <button
                type="button"
                onClick={() => schemaFileInput.current?.click()}
              >
                <Upload size={15} aria-hidden="true" />
                {t('Import schema JSON')}
              </button>
              <button
                type="button"
                onClick={() => endpointFileInput.current?.click()}
              >
                <Upload size={15} aria-hidden="true" />
                {t('Import endpoint JSON')}
              </button>
              <button
                type="button"
                disabled={
                  activeSchema.source === 'bundled' &&
                  activeEndpoint.source === 'bundled'
                }
                onClick={() => {
                  resetBaConfig(configRegion);
                  setConfigError('');
                  setConfigStatus(t('Reset Blue Archive config to defaults.'));
                }}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {t('Reset to defaults')}
              </button>
            </div>
            <label className="setting">
              {t('Load config from allowlisted HTTPS URL')}
              <input
                type="url"
                aria-label={t('Allowlisted config URL')}
                placeholder="https://raw.githubusercontent.com/ba-archive/..."
                value={configUrl}
                onChange={(e) => setConfigUrl(e.target.value)}
              />
            </label>
            <div className="button-row">
              <button
                type="button"
                disabled={configBusy || !configUrl.trim()}
                onClick={() => void handleImportUrl('schema')}
              >
                {t('Fetch schema URL')}
              </button>
              <button
                type="button"
                disabled={configBusy || !configUrl.trim()}
                onClick={() => void handleImportUrl('endpoint')}
              >
                {t('Fetch endpoint URL')}
              </button>
            </div>
            <input
              ref={schemaFileInput}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label={t('Select BA schema JSON file')}
              onChange={(e) => {
                void handleImportJsonFile(e.target.files?.[0], 'schema');
                e.target.value = '';
              }}
            />
            <input
              ref={endpointFileInput}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label={t('Select BA endpoint config JSON file')}
              onChange={(e) => {
                void handleImportJsonFile(e.target.files?.[0], 'endpoint');
                e.target.value = '';
              }}
            />
            {configStatus ? (
              <p role="status" aria-live="polite" className="field-note">
                {configStatus}
              </p>
            ) : null}
            {configError ? (
              <p role="alert" className="error-text">
                {configError}
              </p>
            ) : null}
          </div>
        </details>
      </section>
    </>
  );
}

interface DiscoveredRemoval {
  title: string;
  episodeIds: string[];
  trigger: HTMLButtonElement;
}

const DiscoveredStoryList = memo(function DiscoveredStoryList({
  episodes,
  onRemove,
}: {
  episodes: Episode[];
  onRemove: (removal: DiscoveredRemoval) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const events = useMemo(() => groupStoryEvents(episodes), [episodes]);
  const searching = !!query;
  // Terms may match different stories in an event. Keep the joined text
  // only while searching and rebuild it when the catalog changes.
  const indexedEvents = useMemo(
    () =>
      events.map((event) => ({
        event,
        text: searching
          ? normalizeSearch(
              [event.title, ...event.stories.flatMap(titleSearchValues)]
                .filter(Boolean)
                .join(' '),
            )
          : '',
      })),
    [events, searching],
  );
  const terms = normalizeSearch(query).split(' ');
  const filteredEvents = searching
    ? indexedEvents.filter(({ text }) =>
        terms.every((term) => text.includes(term)),
      )
    : indexedEvents;

  if (!events.length)
    return (
      <p className="field-note">
        {t(
          'No user-discovered stories yet. Sync a catalog or import local Blue Archive files to add newly released chapters.',
        )}
      </p>
    );
  return (
    <>
      <label className="search-field">
        <Search size={16} />
        <input
          type="search"
          aria-label={t('Search discovered stories')}
          placeholder={t('Search discovered stories')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="discovered-list">
        {!filteredEvents.length && (
          <p className="field-note">{t('No matching events')}</p>
        )}
        {filteredEvents.map(({ event }) => (
          <DiscoveredEventRow
            key={`${event.game}:${event.id}`}
            event={event}
            onRemove={onRemove}
          />
        ))}
      </div>
      {!query && (
        <div className="button-row">
          <button
            type="button"
            onClick={(click) =>
              onRemove({
                title: t('Remove all discovered stories'),
                episodeIds: episodes.map((ep) => ep.id),
                trigger: click.currentTarget,
              })
            }
          >
            <Trash2 size={15} aria-hidden="true" />
            {t('Remove all discovered stories')}
          </button>
        </div>
      )}
    </>
  );
});

const DiscoveredEventRow = memo(function DiscoveredEventRow({
  event,
  onRemove,
}: {
  event: StoryEvent;
  onRemove: (removal: DiscoveredRemoval) => void;
}) {
  const { t } = useI18n();
  const diagCount = event.stories.reduce(
    (sum, ep) => sum + (ep.dynamicSource?.diagnostics?.length ?? 0),
    0,
  );
  return (
    <div className="discovered-item">
      <div className="discovered-item-info">
        <small className="muted">
          {gameById(event.game)?.shortName} · {t(event.category)}
        </small>
        <Link className="text-link" to={eventUrl(event)}>
          {event.title}
        </Link>
        <span className="field-note">
          {event.stories.length === 1
            ? t('1 story')
            : t('{count} stories', {
                count: event.stories.length,
              })}
          {diagCount > 0
            ? t(' · {count} compatibility notes', {
                count: diagCount,
              })
            : ''}
        </span>
      </div>
      <button
        type="button"
        aria-label={t('Remove discovered {title}', {
          title: event.title,
        })}
        onClick={(click) =>
          onRemove({
            title: event.title,
            episodeIds: event.stories.map((story) => story.id),
            trigger: click.currentTarget,
          })
        }
      >
        <Trash2 size={15} aria-hidden="true" />
        {t('Remove')}
      </button>
    </div>
  );
});
