import { useState, useSyncExternalStore } from 'react';
import {
  checkDesktopUpdate,
  desktopVersion,
  releasesUrl,
} from '../desktop-updates';
import {
  appSnapshot,
  subscribeApp,
  installApp,
  checkAppUpdate,
  prepareOfflineApp,
  restartForUpdate,
} from '../pwa';
import { useStore } from '../store';
import { useI18n } from '../i18n';

function DesktopUpdates() {
  const { t } = useI18n();
  const [result, setResult] = useState<
    | 'idle'
    | 'checking'
    | 'failed'
    | Awaited<ReturnType<typeof checkDesktopUpdate>>
  >('idle');
  async function check() {
    setResult('checking');
    try {
      setResult(await checkDesktopUpdate());
    } catch {
      setResult('failed');
    }
  }
  return (
    <>
      <div className="button-row">
        <button disabled={result === 'checking'} onClick={check}>
          {result === 'checking'
            ? t('Checking for updates…')
            : t('Check for updates')}
        </button>
        <a
          className="text-link"
          href={releasesUrl}
          target="_blank"
          rel="noreferrer"
        >
          {t('View release on GitHub')}
        </a>
      </div>
      <p className="field-note" role="status">
        {result === 'failed'
          ? t(
              'Could not check for updates. Try again or check GitHub directly.',
            )
          : typeof result === 'object'
            ? result.available
              ? t(
                  'Onlystory {version} is available. Download it from GitHub.',
                  { version: result.version },
                )
              : t('You’re up to date. Latest stable release is {version}.', {
                  version: result.version,
                })
            : null}
      </p>
    </>
  );
}

export function AppInstallation() {
  const { t } = useI18n();
  const app = useSyncExternalStore(subscribeApp, appSnapshot);
  const { transfers } = useStore();
  const downloading = Object.values(transfers).some(
    (job) => job.status === 'downloading',
  );
  return (
    <section aria-labelledby="app-installation-title">
      <h3 id="app-installation-title">{t('App installation')}</h3>
      <p className="field-note" role="status">
        {app.offline === 'ready'
          ? t('Ready to open offline. Download stories before disconnecting.')
          : app.offline === 'preparing'
            ? t('Preparing the app for offline use…')
            : t('Offline launch is not ready.')}
      </p>
      {window.onlystoryDesktop ? (
        <p className="field-note">Onlystory {desktopVersion}</p>
      ) : app.installed ? (
        <p className="field-note">
          {t('Onlystory is running or installed as an app.')}
        </p>
      ) : app.canInstall ? (
        <button onClick={() => void installApp()}>
          {t('Install Onlystory')}
        </button>
      ) : (
        <p className="field-note">
          {t(
            'To install, use your browser’s Install app or Add to Home Screen command. On iPhone or iPad, use Safari’s Share menu.',
          )}
        </p>
      )}
      {window.onlystoryDesktop && !app.updateReady ? (
        <DesktopUpdates />
      ) : app.offline === 'ready' ? (
        <div className="button-row">
          {app.updateReady ? (
            <button disabled={downloading} onClick={restartForUpdate}>
              {t('Restart to update')}
            </button>
          ) : (
            <button
              disabled={app.checking}
              onClick={() => void checkAppUpdate()}
            >
              {app.checking
                ? t('Checking for updates…')
                : t('Check for updates')}
            </button>
          )}
        </div>
      ) : null}
      {app.offline === 'unavailable' &&
      import.meta.env.PROD &&
      window.isSecureContext &&
      'serviceWorker' in navigator ? (
        <button onClick={() => void prepareOfflineApp()}>
          {t('Retry offline setup')}
        </button>
      ) : null}
      {app.updateReady ? (
        <p className="field-note">
          {t('An update is ready.')}{' '}
          {downloading
            ? t('Finish or cancel downloads before restarting.')
            : t('Restart when you are ready. Progress and downloads are kept.')}
        </p>
      ) : null}
      {app.message ? (
        <p className="field-note" role="status">
          {app.message}
        </p>
      ) : null}
    </section>
  );
}
