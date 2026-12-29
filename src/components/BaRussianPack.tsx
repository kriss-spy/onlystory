import { useRef, useState, useSyncExternalStore } from 'react';
import { Download, Upload, RefreshCw } from 'lucide-react';
import { compareVersions } from '../../desktop/release-version.mjs';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import {
  installRussianPack,
  latestRussianRelease,
  removeRussianPack,
  russianPack,
  subscribeRussian,
} from '../downloads/ba/russian';

export function BaRussianPack() {
  const { t } = useI18n();
  const { setData } = useStore();
  const installed = useSyncExternalStore(subscribeRussian, russianPack);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function update(action: File | 'download' | 'remove' | 'update') {
    setCurrent(false);
    setBusy(true);
    setError('');
    try {
      if (action === 'remove') await removeRussianPack();
      else if (action === 'update') {
        const release = await latestRussianRelease();
        if (
          installed &&
          installed.version !== 'original' &&
          compareVersions(installed.version, release.version) >= 0
        ) {
          setCurrent(true);
          return;
        }
        await installRussianPack(undefined, release);
      } else {
        await installRussianPack(action === 'download' ? undefined : action);
        if (installed) return;
        setData((old) => {
          const games = old.preferences.games;
          return {
            ...old,
            preferences: {
              ...old.preferences,
              games: { ...games, ba: { ...games?.ba, textLocale: 'ru' } },
            },
          };
        });
      }
    } catch {
      setError(
        action === 'download'
          ? 'Download failed. Import the ZIP from GitHub Releases.'
          : action === 'update'
            ? 'Update failed. Your installed translation is unchanged.'
            : action === 'remove'
              ? 'Could not remove the translation.'
              : 'Import failed. Choose the translation ZIP from GitHub Releases and check available storage.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3>Русский · {t('Fan translation')}</h3>
      <p className="field-note">
        {t(
          'JP main story translated by {name}. Installing selects Russian dialogue.',
          {
            name: 'Guayano420vibe',
          },
        )}{' '}
        <a
          href="https://github.com/kriss-spy/onlystory/releases/tag/ba-ru-v1"
          target="_blank"
          rel="noreferrer"
        >
          GitHub Releases
        </a>
      </p>
      <input
        hidden
        ref={input}
        type="file"
        accept=".zip"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void update(file);
          event.target.value = '';
        }}
      />
      {installed && (
        <p className="field-note">
          {installed.version === 'original'
            ? t('Original fan translation')
            : t('Installed version {version}', { version: installed.version })}
        </p>
      )}
      <div className="button-row">
        {installed ? (
          <button disabled={busy} onClick={() => void update('update')}>
            <RefreshCw size={16} />
            {t('Update Russian translation')}
          </button>
        ) : (
          <button disabled={busy} onClick={() => void update('download')}>
            <Download size={16} />
            {t('Download Russian (about 2 MiB)')}
          </button>
        )}
        <button disabled={busy} onClick={() => input.current?.click()}>
          <Upload size={16} />
          {t('Import ZIP')}
        </button>
        {installed && (
          <button disabled={busy} onClick={() => void update('remove')}>
            {t('Remove Russian translation')}
          </button>
        )}
      </div>
      {current && (
        <p role="status" className="field-note">
          {t('The Russian translation is up to date.')}
        </p>
      )}
      {busy && (
        <p role="status" className="field-note">
          {t('Updating translation…')}
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {t(error)}
        </p>
      )}
    </>
  );
}
