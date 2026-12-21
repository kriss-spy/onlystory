import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  baVoiceClips,
  countBaVoices,
  updateBaVoices,
} from '../playback/ba/imported-voices';

export function BaVoiceImport() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const line = params.get('line');
  const example =
    line && /^\d+:\d+$/.test(line)
      ? line.replace(':', '_') + '.wav'
      : '11000_4.wav';
  const input = useRef<HTMLInputElement>(null);
  const [count, setCount] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void countBaVoices()
      .then(setCount)
      .catch(() => setError('Local voice storage is unavailable.'));
  }, []);

  async function update(files: File[] | 'clear') {
    if (files !== 'clear' && !files.length) return;
    setConfirm(false);
    const clips = files === 'clear' ? files : baVoiceClips(files);
    if (!clips) {
      setError(
        'Choose a nonempty audio file for each passage, with no duplicate IDs.',
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      setCount(await updateBaVoices(clips));
    } catch {
      setError(
        'Could not save voice changes. Check available storage and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h3>{t('Blue Archive voices')}</h3>
      <p className="field-note">
        {t(
          'Add local clips for lines without official voices. Name files group_row.mp3, .ogg or .wav using the zero-based script row, for example {filename}. Matching imports are replaced.',
          { filename: example },
        )}
      </p>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".mp3,.ogg,.wav"
        onChange={(event) => {
          void update(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
      <div className="button-row">
        {confirm ? (
          <>
            <button onClick={() => void update('clear')}>
              {t('Remove all imported voices')}
            </button>
            <button onClick={() => setConfirm(false)}>{t('Cancel')}</button>
          </>
        ) : (
          <>
            <button
              disabled={busy || count === undefined}
              onClick={() => input.current?.click()}
            >
              <Upload size={16} />
              {t('Import voice clips')}
            </button>
            {!!count && (
              <button disabled={busy} onClick={() => setConfirm(true)}>
                {t('Remove voices')}
              </button>
            )}
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="error-text">
          {t(error)}
        </p>
      )}
      <p role="status" className="field-note">
        {busy
          ? t('Saving voice clips…')
          : count !== undefined && t('Local voice clips: {count}', { count })}
      </p>
    </section>
  );
}
