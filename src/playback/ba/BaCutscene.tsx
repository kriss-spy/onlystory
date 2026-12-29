import { useEffect, useRef, useState } from 'react';
import { useMediaUrl } from '../../hooks';
import { useI18n } from '../../i18n';
import type { Locale } from '../../model';
import { usePlaybackPreferences } from '../../store';
import { playbackMessage } from '../messages';
import {
  captionLanguage,
  cutsceneFilename,
  type BaCutsceneCaption,
} from './cutscene';
import type { BaCutsceneAsset } from './types';

export interface CutscenePlayback {
  path: string;
  asset: BaCutsceneAsset;
  done: () => void;
}

export function BaCutscene({
  playback,
  textLocale,
  captions,
  reduced,
}: {
  playback: CutscenePlayback;
  textLocale: Locale;
  captions?: BaCutsceneCaption[];
  reduced: boolean;
}) {
  const { t } = useI18n();
  const { path, asset, done } = playback;
  const { soundVolume } = usePlaybackPreferences();
  const src = useMediaUrl(asset.supported ? asset.url : undefined);
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const language = captionLanguage(captions, textLocale);
  useEffect(() => {
    if (video.current) video.current.volume = soundVolume;
  }, [soundVolume, src, language]);
  useEffect(() => {
    const player = video.current;
    if (!player || !captions?.length || !src) return;
    const track =
      player.textTracks[0] ??
      player.addTextTrack('subtitles', t('Cutscene subtitles'), language);
    track.mode = 'showing';
    const cues = captions.map(
      (cue) => new VTTCue(cue.start, cue.end, cue[language]!),
    );
    for (const cue of cues) track.addCue(cue);
    return () => {
      for (const cue of cues) track.removeCue(cue);
    };
  }, [src, captions, language, t]);

  if (asset.supported && !failed)
    return (
      <video
        key={language}
        className="ba-cutscene-video"
        ref={video}
        src={src}
        aria-label={t('Cutscene')}
        controls
        playsInline
        autoPlay={!reduced}
        onEnded={done}
        onError={() => setFailed(true)}
      />
    );

  return (
    <div className="ba-cutscene-notice" role="status">
      <strong>{t('3D cutscene unavailable')}</strong>
      <p>
        {asset.supported
          ? t('The cutscene recording could not be played.')
          : playbackMessage(t, asset.reason)}
      </p>
      <p>{cutsceneFilename(path) ?? path}</p>
      {captions?.length ? (
        <details onClick={(event) => event.stopPropagation()}>
          <summary>{t('Cutscene subtitles')}</summary>
          {captions.map((cue) => (
            <p key={cue.start} lang={language}>
              {cue[language]}
            </p>
          ))}
        </details>
      ) : null}
      <button
        autoFocus
        onClick={(event) => {
          event.stopPropagation();
          done();
        }}
      >
        {t('Continue story')}
      </button>
    </div>
  );
}
