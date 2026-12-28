import { StoryLimitations } from './StoryLimitations';
import { StoryActions, useStoryMenu } from './StoryActions';
import { useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, Download } from 'lucide-react';
import { episodeById } from '../content';
import { passageUrl, startSave, gamePreferences, isRead } from '../model';
import { episodeTitle } from '../localized-titles';
import type { StoryRow } from '../catalog';
import { isInstalled, useStore } from '../store';
import { useI18n } from '../i18n';
import { useNarrow } from '../hooks';
import {
  DownloadCheckbox,
  DownloadSupportNotice,
  useDownloadSelection,
} from './DownloadSelection';

const scrollPositions = new Map<string, number>();
export function StoryList({
  rows,
  from,
  catalogFrom,
  independent = false,
}: {
  rows: StoryRow[];
  from: string;
  catalogFrom?: string;
  independent?: boolean;
}) {
  const { t } = useI18n();
  const { data, transfers } = useStore();
  const contextMenu = useStoryMenu();
  const selection = useDownloadSelection();
  const scroll = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const layout = data.preferences.catalogLayout ?? 'list';
  const columns = layout === 'grid' && !narrow ? 2 : 1;
  const height =
    layout === 'table'
      ? narrow
        ? 116
        : 84
      : layout === 'grid'
        ? 168
        : narrow
          ? 148
          : 116;
  const large = rows.length > 80;
  const scrollKey = `${from}:${independent}:${layout}`;
  useLayoutEffect(() => {
    if (large && scroll.current)
      scroll.current.scrollTop = scrollPositions.get(scrollKey) ?? 0;
  }, [large, scrollKey]);
  const virtual = useVirtualizer({
    count: large ? Math.ceil(rows.length / columns) : 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => height,
    overscan: 5,
  });
  useLayoutEffect(() => {
    virtual.measure();
  }, [virtual, height, columns]);
  const lastFork = rows.reduce(
    (last, row, index) => (!row.branch || row.branchStart ? index : last),
    -1,
  );
  const render = (row: StoryRow, index: number, start?: number) => {
    const { episode, branch } = row;
    const title = episodeTitle(
      episode,
      gamePreferences(data.preferences, episode.game).catalogLocale,
    );
    // Stress archives use existing, explicitly fictional playback fixtures.
    const actual =
      episodeById(episode.id) ??
      (import.meta.env.DEV && episode.id.startsWith('stress-')
        ? episodeById('gfl2-1')!
        : episode);
    const target = { episodes: [actual], scope: 'story' as const, title };
    const save = data.saves[actual.id];
    const installed = isInstalled(data, actual);
    const ba = actual.content?.format === 'ba-text-v1';
    const integrity = ba
      ? data.installations?.[actual.id]?.baIntegrity
      : undefined;
    const href = passageUrl(actual, save ?? startSave(actual));
    return (
      <li
        key={episode.id}
        onContextMenu={contextMenu(target)}
        data-story-id={episode.id}
        data-story-kind={branch ? 'side' : 'main'}
        className={`story-path-item ${branch ? 'side-story' : ''} ${row.branchStart ? 'branch-start' : ''} ${row.branchEnd ? 'branch-end' : ''} ${large ? 'virtual-story' : ''}`}
        style={
          start === undefined
            ? undefined
            : {
                width: `${100 / columns}%`,
                left: `${((index % columns) * 100) / columns}%`,
                transform: `translateY(${start}px)`,
              }
        }
      >
        {!independent && index <= lastFork ? (
          <span
            aria-hidden="true"
            className={`main-spine ${index === 0 ? 'spine-start' : ''} ${index === lastFork ? (branch ? 'spine-fork-end' : 'spine-end') : ''}`}
          />
        ) : null}
        {branch ? <span aria-hidden="true" className="branch-spine" /> : null}
        <span aria-hidden="true" className="story-point" />
        <article
          className={`story-card ${selection.selected.has(actual.id) ? 'download-selected' : ''}`}
        >
          <DownloadCheckbox
            episodes={[actual]}
            label={t('Select {value0}', { value0: title })}
          />
          <Link
            className="story-card-link"
            aria-disabled={
              selection.selecting && !selection.eligible(actual)
                ? true
                : undefined
            }
            onClick={(event) => {
              if (selection.selecting) {
                event.preventDefault();
                selection.toggle([actual]);
              }
            }}
            to={href}
            state={{ from, catalogFrom }}
          >
            <small>
              {branch
                ? t('Side story{value0}', {
                    value0: branch.title ? ` · ${branch.title}` : '',
                  })
                : t('{value0} · {value1}', {
                    value0:
                      episode.game === 'ba'
                        ? episode.category === 'Event'
                          ? t('Event story')
                          : t(episode.category)
                        : t('Main story'),
                    value1: String(episode.order).padStart(2, '0'),
                  })}
              <StoryLimitations data={data} episode={actual} />
            </small>
            <h2>{title}</h2>
            <p>{episode.description}</p>
            <span className="episode-meta">
              <DownloadSupportNotice episodes={[actual]} />
              {transfers[actual.id]?.status === 'failed' ? (
                <span
                  className="download-error"
                  title={transfers[actual.id].error}
                >
                  {t(transfers[actual.id].message ?? 'Download failed')}
                </span>
              ) : null}
              {isRead(data, actual) ? (
                <>
                  <Check size={12} />
                  {t('Read')}
                </>
              ) : save && !save.completed ? (
                t('In progress')
              ) : episode.availability === 'incomplete' ? (
                t('Partial archive')
              ) : null}
              {integrity === 'failed' && (
                <span className="download-error">{t('Needs repair')}</span>
              )}
              {ba &&
                !installed &&
                integrity !== 'failed' &&
                transfers[actual.id]?.status !== 'failed' && (
                  <span>{t('Not checked')}</span>
                )}
              {installed ? (
                <span className="downloaded-mark">
                  <Download size={12} aria-hidden="true" />
                  {t('Downloaded')}
                  {integrity === 'verified'
                    ? ' · ' + t('Verified')
                    : integrity === 'warning'
                      ? ' · ' + t('Playback warnings')
                      : ba
                        ? ' · ' + t('Check on open')
                        : null}
                </span>
              ) : null}
              <span>
                {episode.minutes}
                {t(' min')}
              </span>
            </span>
          </Link>
          <StoryActions {...target} />
        </article>
      </li>
    );
  };
  return (
    <div
      ref={scroll}
      onScroll={(e) =>
        scrollPositions.set(scrollKey, e.currentTarget.scrollTop)
      }
      className={`story-list-scroll story-layout-${layout} ${large ? 'large-story-list' : ''}`}
      style={{ '--story-row-height': `${height}px` } as React.CSSProperties}
    >
      <ol
        className={`story-list ${independent ? 'independent-stories' : ''}`}
        aria-label={
          independent
            ? t('Side stories outside the main timeline')
            : t('Event stories')
        }
        style={
          large
            ? { height: virtual.getTotalSize(), position: 'relative' }
            : undefined
        }
      >
        {large
          ? virtual.getVirtualItems().flatMap((item) =>
              Array.from(
                { length: columns },
                (_, column) => item.index * columns + column,
              )
                .filter((index) => index < rows.length)
                .map((index) => render(rows[index], index, item.start)),
            )
          : rows.map((row, index) => render(row, index))}
      </ol>
    </div>
  );
}
