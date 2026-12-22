import { useSyncExternalStore } from 'react';
import {
  checkDesktopUpdate,
  desktopVersion,
  releasesUrl,
  type UpdateChannel,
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

type Release = Awaited<ReturnType<typeof checkDesktopUpdate>>;
type UpdateState = {
  channel: UpdateChannel;
  release?: Release;
  status:
    | 'idle'
    | 'checking'
    | 'failed'
    | 'checked'
    | 'downloading'
    | 'canceling'
    | 'downloadFailed'
    | 'ready'
    | 'installing'
    | 'installFailed';
  percent?: number;
};

// Keep the transfer visible when the user returns to Settings.
let update: UpdateState = { channel: 'stable', status: 'idle' };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: UpdateState) {
  update = next;
  for (const listener of listeners) listener();
}
const snapshot = () => update;

function DesktopUpdates({ downloading }: { downloading: boolean }) {
  const { t } = useI18n();
  const { data, preferences } = useStore();
  const channel = data.preferences.updateChannel ?? 'stable';
  const state = useSyncExternalStore(subscribe, snapshot);
  const updater = window.onlystoryDesktop?.updater;
  const { status, release, percent } =
    state.channel === channel
      ? state
      : { status: 'idle' as const, release: undefined, percent: undefined };
  const busy = ['checking', 'downloading', 'canceling', 'installing'].includes(
    status,
  );
  const ready = status === 'ready' || status === 'installFailed';
  const suffix =
    updater &&
    {
      linux: 'linux-x64.tar.gz',
      setup: 'Setup-x64.exe',
      portable: 'portable-x64.exe',
    }[updater.kind];
  const canDownload =
    updater &&
    release?.available &&
    release.assets.includes(`Onlystory-${release.version}-${suffix}`);
  async function check() {
    updater?.cancel();
    publish({ channel, status: 'checking' });
    try {
      const next = await checkDesktopUpdate(desktopVersion, channel);
      publish({ channel, status: 'checked', release: next });
    } catch {
      publish({ channel, status: 'failed' });
    }
  }
  async function download() {
    if (!updater || !release) return;
    publish({ channel, release, status: 'downloading', percent: 0 });
    try {
      await updater.download(release.tag, channel, (percent) => {
        if (update.status === 'downloading')
          publish({ channel, release, status: 'downloading', percent });
      });
      publish({
        channel,
        release,
        status: update.status === 'canceling' ? 'checked' : 'ready',
      });
    } catch {
      publish({
        channel,
        release,
        status: update.status === 'canceling' ? 'checked' : 'downloadFailed',
      });
    }
  }
  async function install() {
    if (!updater || !release || downloading) return;
    publish({ channel, release, status: 'installing' });
    try {
      if (!(await updater.install()))
        publish({ channel, release, status: 'ready' });
    } catch {
      publish({ channel, release, status: 'installFailed' });
    }
  }
  function message() {
    if (status === 'failed')
      return t(
        'Could not check for updates. Try again or check GitHub directly.',
      );
    if (status === 'downloadFailed')
      return t(
        'Could not download or verify the update. Retry or download it from GitHub.',
      );
    if (status === 'installFailed')
      return t(
        'Could not start the update. Check folder permissions or install it from GitHub.',
      );
    if (status === 'downloading' || status === 'canceling')
      return t('Downloading update · {percent}%', { percent: percent ?? 0 });
    if (status === 'installing') return t('Preparing update…');
    if (!release) return null;
    const params = { version: release.version };
    if (ready && downloading)
      return t('Finish or cancel downloads before restarting.');
    if (ready) return t('Onlystory {version} is ready to install.', params);
    if (release.available)
      return t('Onlystory {version} is available.', params);
    return t(
      'You’re up to date. Latest version on this channel is {version}.',
      params,
    );
  }
  return (
    <>
      <label className="setting">
        {t('Update channel')}
        <select
          aria-label={t('Update channel')}
          value={channel}
          disabled={busy}
          onChange={(event) => {
            const next =
              event.target.value === 'prerelease' ? 'prerelease' : 'stable';
            updater?.cancel();
            publish({ channel: next, status: 'idle' });
            preferences({ updateChannel: next });
          }}
        >
          <option value="stable">{t('Stable')}</option>
          <option value="prerelease">{t('Stable + prereleases')}</option>
        </select>
      </label>
      <div className="button-row">
        <button disabled={busy} onClick={check}>
          {status === 'checking'
            ? t('Checking for updates…')
            : t('Check for updates')}
        </button>
        <a
          className="text-link"
          href={release?.releaseUrl ?? releasesUrl}
          target="_blank"
          rel="noreferrer"
        >
          {t('View release on GitHub')}
        </a>
      </div>
      <p className="field-note" role="status">
        {message()}
      </p>
      {canDownload && (
        <div className="button-row">
          {status === 'downloading' || status === 'canceling' ? (
            <>
              <progress
                max={100}
                value={percent}
                aria-label={t('Download update')}
              />
              <button
                disabled={status === 'canceling'}
                onClick={() => {
                  publish({ ...state, status: 'canceling' });
                  updater.cancel();
                }}
              >
                {t('Cancel download')}
              </button>
            </>
          ) : ready || status === 'installing' ? (
            <button disabled={busy || downloading} onClick={install}>
              {updater.kind === 'setup'
                ? t('Open installer')
                : t('Restart and update')}
            </button>
          ) : (
            <button onClick={download}>{t('Download update')}</button>
          )}
        </div>
      )}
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
        <DesktopUpdates downloading={downloading} />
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
