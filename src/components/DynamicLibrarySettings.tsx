import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { FolderOpen, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { groupStoryEvents, eventUrl } from '../catalog';
import { gameById } from '../content';
import { syncPjskLiveCatalog } from '../downloads/pjsk-live';
import {
  discoverAndImportBaLocalFolder,
  syncBaLiveCatalog,
} from '../downloads/ba-live';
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

export function DynamicLibrarySettings({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  const { t, locale } = useI18n();
  const { userCatalog, removeDiscovered, notify } = useStore();
  useSyncExternalStore(subscribeBaConfig, getBaConfigSnapshot);

  const desktop = typeof window !== 'undefined' && !!window.onlystoryDesktop;

  const [pjskBusy, setPjskBusy] = useState(false);
  const [baBusy, setBaBusy] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncError, setSyncError] = useState('');

  const [configRegion, setConfigRegion] = useState<BaRegion>('jp');
  const [configUrl, setConfigUrl] = useState('');
  const [configBusy, setConfigBusy] = useState(false);
  const [configStatus, setConfigStatus] = useState('');
  const [configError, setConfigError] = useState('');

  const baFolderInput = useRef<HTMLInputElement>(null);
  const baFilesInput = useRef<HTMLInputElement>(null);
  const schemaFileInput = useRef<HTMLInputElement>(null);
  const endpointFileInput = useRef<HTMLInputElement>(null);

  const discoveredEvents = useMemo(
    () => groupStoryEvents(userCatalog.episodes),
    [userCatalog.episodes],
  );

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

  const runPjskSync = async () => {
    setPjskBusy(true);
    setSyncError('');
    setSyncStatus(t('Checking Project SEKAI catalog…'));
    try {
      const result = await syncPjskLiveCatalog({
        onProgress: (msg) => setSyncStatus(t(msg)),
      });
      const message =
        result.discoveredEpisodes > 0
          ? t('Project SEKAI sync complete: {count} new stories discovered.', {
              count: result.discoveredEpisodes,
            })
          : t('Project SEKAI catalog is up to date.');
      setSyncStatus(message);
      notify(message);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t('Project SEKAI sync failed.');
      setSyncError(message);
      setSyncStatus('');
    } finally {
      setPjskBusy(false);
    }
  };

  const runBaSync = async () => {
    setBaBusy(true);
    setSyncError('');
    setSyncStatus(t('Checking Blue Archive catalog…'));
    try {
      const result = await syncBaLiveCatalog({
        region: configRegion,
        onProgress: (msg) => setSyncStatus(t(msg)),
      });
      const message = result.skipped
        ? t('Blue Archive catalog is up to date ({version}).', {
            version: result.version,
          })
        : result.discoveredEpisodes > 0
          ? t('Blue Archive sync complete: {count} new stories discovered.', {
              count: result.discoveredEpisodes,
            })
          : t('Blue Archive catalog checked: no new stories found.');
      setSyncStatus(message);
      notify(message);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t('Blue Archive sync failed.');
      setSyncError(message);
      setSyncStatus('');
    } finally {
      setBaBusy(false);
    }
  };

  const handleBaLocalFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const files = Array.from(fileList);
    setLocalBusy(true);
    setSyncError('');
    setSyncStatus(t('Scanning selected Blue Archive folder…'));
    try {
      const result = await discoverAndImportBaLocalFolder(files, {
        region: configRegion,
        onProgress: (msg) => setSyncStatus(t(msg)),
      });
      const message =
        result.discoveredEpisodes > 0
          ? t('Discovered {count} Blue Archive stories from local files.', {
              count: result.discoveredEpisodes,
            })
          : t('No new Blue Archive stories found in the selected files.');
      setSyncStatus(message);
      notify(message);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t('Could not read Blue Archive files.');
      setSyncError(message);
      setSyncStatus('');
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

  return (
    <>
      <section aria-labelledby="live-discovery-heading">
        <h3 id="live-discovery-heading">{t('Live story discovery')}</h3>
        <p className="field-note">
          {t(
            'Discover newly released stories directly from official catalogs without waiting for an app update.',
          )}
        </p>
        <div className="button-row">
          <button
            type="button"
            disabled={pjskBusy}
            onClick={() => void runPjskSync()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {pjskBusy ? t('Syncing Project SEKAI…') : t('Sync Project SEKAI')}
          </button>
          <button
            type="button"
            disabled={baBusy || !desktop}
            title={
              desktop
                ? undefined
                : t(
                    'Requires the desktop app. On the web, use Blue Archive local folder import below.',
                  )
            }
            onClick={() => void runBaSync()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {baBusy ? t('Syncing Blue Archive…') : t('Sync Blue Archive')}
          </button>
        </div>
        {!desktop ? (
          <p className="field-note">
            {t(
              'Blue Archive live sync requires the desktop app. In a web browser, import local BA files below.',
            )}
          </p>
        ) : null}
        {userCatalog.syncState.pjsk?.lastSyncedAt ? (
          <p className="field-note">
            {t('Project SEKAI last synced: {time}', {
              time: formatTimestamp(userCatalog.syncState.pjsk.lastSyncedAt),
            })}
          </p>
        ) : null}
        {userCatalog.syncState.ba?.lastSyncedAt ? (
          <p className="field-note">
            {t('Blue Archive last synced: {time} ({version})', {
              time: formatTimestamp(userCatalog.syncState.ba.lastSyncedAt),
              version: userCatalog.syncState.ba.version ?? '—',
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
        {syncStatus ? (
          <p role="status" aria-live="polite" className="field-note">
            {syncStatus}
          </p>
        ) : null}
        {syncError ? (
          <p role="alert" className="error-text">
            {syncError}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="discovered-stories-heading">
        <h3 id="discovered-stories-heading">
          {t('Discovered stories ({count})', {
            count: userCatalog.episodes.length,
          })}
        </h3>
        {!discoveredEvents.length ? (
          <p className="field-note">
            {t(
              'No user-discovered stories yet. Sync a catalog or import local Blue Archive files to add newly released chapters.',
            )}
          </p>
        ) : (
          <div className="discovered-list">
            {discoveredEvents.map((event) => {
              const diagCount = event.stories.reduce(
                (sum, ep) => sum + (ep.dynamicSource?.diagnostics?.length ?? 0),
                0,
              );
              return (
                <div
                  key={`${event.game}:${event.id}`}
                  className="discovered-item"
                >
                  <div className="discovered-item-info">
                    <small className="muted">
                      {gameById(event.game)?.shortName} · {t(event.category)}
                    </small>
                    <Link
                      className="text-link"
                      to={eventUrl(event)}
                      onClick={onNavigate}
                    >
                      {event.title}
                    </Link>
                    <span className="field-note">
                      {event.stories.length === 1
                        ? t('1 story')
                        : t('{count} stories', { count: event.stories.length })}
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
                    onClick={() =>
                      void removeDiscovered({
                        game: event.game,
                        collectionId: event.id,
                      })
                    }
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    {t('Remove')}
                  </button>
                </div>
              );
            })}
            <div className="button-row">
              <button
                type="button"
                onClick={() =>
                  void removeDiscovered({
                    episodeIds: userCatalog.episodes.map((ep) => ep.id),
                  })
                }
              >
                <Trash2 size={15} aria-hidden="true" />
                {t('Remove all discovered stories')}
              </button>
            </div>
          </div>
        )}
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
