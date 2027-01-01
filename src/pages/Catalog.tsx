import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Link,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Search,
  Download,
  BookOpen,
  CircleCheck,
  Play,
  Route,
  Layers,
  HardDrive,
} from 'lucide-react';
import { episodeById, gameById } from '../content';
import { compareReleaseDates, groupStoryEvents } from '../catalog';
import { catalogEventUrl, catalogMode, catalogSource } from '../catalog-source';
import { isInstalled, useStore } from '../store';
import { GettingStarted } from '../components/GettingStarted';
import { useI18n } from '../i18n';
import { EmptyState } from '../components/Primitives';
import { PageTitle } from '../components/Shell';
import { CatalogWorkspace } from '../components/CatalogWorkspace';
import { eventArtwork, gameArtwork } from '../covers';
import { pjskGroups } from '../pjsk-groups';
import { PjskGroupMark } from '../components/PjskGroupMark';
import { storyCategories } from '../story-categories';
import { baSchools, featuredSchools } from '../ba-schools';
import { SchoolMarks } from '../components/SchoolMarks';
import { EventCover } from '../components/EventCover';
import { StoryActions, useStoryMenu } from '../components/StoryActions';
import { indexCatalog, searchCatalog } from '../catalog-search';
import { normalizeSearch } from '../search';
import { CatalogLayout } from '../components/CatalogLayout';
import { TextLanguages } from '../components/TextLanguages';
import { gamePreferences, isRead } from '../model';
import { readerUrl, routeUrl } from '../reading-routes';
import { collectionTitle, episodeTitle } from '../localized-titles';
import { SearchInput } from '../components/SearchInput';
import {
  DownloadCheckbox,
  DownloadSelectionButton,
  DownloadSupportNotice,
  useDownloadSelection,
} from '../components/DownloadSelection';

function highlight(text: string, query: string) {
  const start = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (start < 0 || !query.trim()) return text;
  const end = start + query.trim().length;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

const scrollPositions = new Map<string, number>();
const eventTypes = [
  { value: 'story', label: 'Story Events' },
  { value: 'collaboration', label: 'Collaborations' },
  { value: 'special', label: 'Seasonal / Special' },
] as const;
export function CatalogPage() {
  const { t } = useI18n();
  const { game: id } = useParams();
  const game = gameById(id);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { data, userCatalog } = useStore();
  const titleLocale = game
    ? gamePreferences(data.preferences, game.id).catalogLocale
    : data.preferences.catalogLocale;
  const selection = useDownloadSelection();
  const scroll = useRef<HTMLDivElement>(null);
  const contextMenu = useStoryMenu();
  const layout = data.preferences.catalogLayout ?? 'grid';
  const [gridColumns, setGridColumns] = useState(1);
  const columns = layout === 'grid' ? gridColumns : 1;
  const view = params.get('view') ?? 'all';
  const query = params.get('q') ?? '';
  const requestedGroup = params.get('group');
  const group =
    game?.id === 'pjsk' && pjskGroups.some(({ id }) => id === requestedGroup)
      ? requestedGroup
      : 'all';
  const requestedCategory = params.get('category');
  const categories = storyCategories(game?.id);
  const category =
    categories.find((value) => value === requestedCategory) ?? 'all';
  const school =
    game?.id === 'ba' && baSchools.some((s) => s.id === params.get('school'))
      ? params.get('school')!
      : 'all';
  const requestedSort = params.get('sort');
  const requestedType = params.get('eventType');
  const eventType = eventTypes.some((type) => type.value === requestedType)
    ? (requestedType ?? 'all')
    : 'all';
  const showEventTypes = game?.id === 'gfl1' && category === 'Event';
  const searching = !!normalizeSearch(query);
  const defaultSort = searching
    ? 'relevance'
    : game?.id === 'ba' && category === 'Main story'
      ? 'story'
      : 'release-newest';
  const sort = [
    'story',
    'release',
    'release-newest',
    'title',
    'title-desc',
    'progress',
  ].includes(requestedSort ?? '')
    ? requestedSort!
    : defaultSort;
  const { examples, previews, stress } = catalogMode(params);
  const events = useMemo(
    () =>
      groupStoryEvents(catalogSource(game?.id, { examples, previews, stress })),
    [game?.id, examples, previews, stress, userCatalog.episodes],
  );
  const index = useMemo(
    () => (searching ? indexCatalog(events) : []),
    [events, searching],
  );
  const matches = useMemo(
    () => (searching ? searchCatalog(index, query) : undefined),
    [index, query, searching],
  );
  const eventOrder = useMemo(
    () => new Map(events.map((event, index) => [event.id, index])),
    [events],
  );
  const missingCategory =
    game?.id === 'ba' &&
    category !== 'all' &&
    !events.some((event) => event.category === category);
  const schoolCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (game?.id === 'ba') {
      for (const event of events) {
        const ids = new Set(featuredSchools(event).map((school) => school.id));
        for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [game?.id, events]);
  const missingSchool = school !== 'all' && !schoolCounts.has(school);
  const filtered = useMemo(
    () =>
      events
        .filter(
          (event) =>
            (!matches || matches.has(event.id)) &&
            (view !== 'installed' ||
              event.stories.some((story) => isInstalled(data, story))) &&
            (view !== 'unread' ||
              event.stories.some((story) => !isRead(data, story))) &&
            (view !== 'read' ||
              event.stories.every((story) => isRead(data, story))) &&
            (category === 'all'
              ? event.category !== 'Unclassified' ||
                !!matches ||
                view === 'installed' ||
                view === 'read'
              : event.category === category) &&
            (group === 'all' ||
              event.stories.some((story) => story.group === group)) &&
            (school === 'all' ||
              featuredSchools(event).some((s) => s.id === school)) &&
            (!showEventTypes ||
              eventType === 'all' ||
              event.eventType === eventType),
        )
        .sort((a, b) => {
          if (matches && sort === 'relevance') {
            const left = matches.get(a.id)!;
            const right = matches.get(b.id)!;
            return (
              left.score - right.score || (right.count ?? 0) - (left.count ?? 0)
            );
          }
          if (sort === 'story') return 0;
          if (sort === 'title' || sort === 'title-desc')
            return (
              collectionTitle(a, titleLocale).localeCompare(
                collectionTitle(b, titleLocale),
              ) * (sort === 'title' ? 1 : -1)
            );
          if (sort === 'progress') {
            const fraction = (event: typeof a) =>
              event.stories.filter((story) => isRead(data, story)).length /
              event.stories.length;
            return (
              fraction(b) - fraction(a) ||
              collectionTitle(a, titleLocale).localeCompare(
                collectionTitle(b, titleLocale),
              )
            );
          }
          const newest = sort === 'release-newest';
          return (
            compareReleaseDates(a, b, newest) ||
            (a.date && b.date
              ? (eventOrder.get(a.id)! - eventOrder.get(b.id)!) *
                (newest ? -1 : 1)
              : 0)
          );
        }),
    [
      events,
      eventOrder,
      matches,
      category,
      group,
      school,
      sort,
      showEventTypes,
      eventType,
      view,
      data.readStatus,
      data.saves,
      data.installations,
      data.installed,
      data.preferences,
      titleLocale,
    ],
  );
  const undated = filtered.filter((event) => !event.date).length;
  const releaseOrder = sort === 'release' || sort === 'release-newest';
  const large = filtered.length > 80;
  const hasResults = filtered.length > 0;
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container || layout !== 'grid') return;
    const resize = () =>
      setGridColumns(
        Math.max(1, Math.floor((container.clientWidth + 18) / 308)),
      );
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [layout, hasResults]);
  const rowHeight =
    layout === 'table' ? (searching ? 115 : 92) : layout === 'grid' ? 264 : 124;
  const virtual = useVirtualizer({
    count: large ? Math.ceil(filtered.length / columns) : 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: layout === 'grid' ? 3 : 5,
  });
  useLayoutEffect(() => {
    virtual.measure();
  }, [virtual, rowHeight, columns]);
  const key = location.pathname + location.search + ':' + layout;
  useLayoutEffect(() => {
    if (scroll.current)
      scroll.current.scrollTop = scrollPositions.get(key) ?? 0;
  }, [key]);
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    const defaultValue =
      key === 'sort' ? defaultSort : key === 'q' ? '' : 'all';
    if (key === 'storyType') {
      next.delete('category');
      next.delete('eventType');
      if (value.startsWith('event:')) {
        next.set('category', 'Event');
        next.set('eventType', value.slice(6));
      } else if (value !== 'all') next.set('category', value);
    } else if (value && value !== defaultValue) next.set(key, value);
    else next.delete(key);
    if (key === 'category') next.delete('eventType');
    setParams(next, { replace: true });
  };
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    for (const key of ['view', 'group', 'school', 'category', 'eventType'])
      next.delete(key);
    setParams(next, { replace: true });
  };
  const recent = useMemo(() => {
    if (!game) return;
    return Object.values(data.saves)
      .filter((save) => {
        const episode = episodeById(save.episodeId);
        return (
          episode?.game === game.id &&
          !save.completed &&
          !isRead(data, episode) &&
          (examples
            ? !episode.origin
            : episode.origin === 'game' && !!episode.preview === previews)
        );
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }, [
    game,
    examples,
    previews,
    data.saves,
    data.readStatus,
    userCatalog.episodes,
  ]);
  if (!game)
    return (
      <main className="page">
        <EmptyState
          title={t('Game not found')}
          action={<Link to="/games">{t('Return to library')}</Link>}
        />
      </main>
    );
  if (
    game.id === 'gfl2' &&
    !events.length &&
    !examples &&
    window.onlystoryDesktop?.platform === 'android'
  )
    return (
      <main className="page">
        <PageTitle title={game.name} />
        <EmptyState title={t('GFL2 is unavailable on Android')}>
          {t(
            'This app cannot download or import GFL2 stories. To read them, open a prepared local library in the web reader on a computer.',
          )}
        </EmptyState>
      </main>
    );
  const resume = recent && episodeById(recent.episodeId);
  const render = (index: number, start?: number) => {
    const event = filtered[index];
    const cover = eventArtwork(event);
    const target = {
      episodes: event.stories,
      scope: 'event' as const,
      title: collectionTitle(event, titleLocale),
    };

    const match = matches?.get(event.id);
    const url = catalogEventUrl(event, params);
    const destination = match?.storyQuery
      ? url +
        (url.includes('?') ? '&' : '?') +
        new URLSearchParams({ q: match.storyQuery })
      : url;
    const title = highlight(target.title, query);
    const detail =
      match && match.label !== target.title ? (
        <span className="catalog-match" title={match.label}>
          {match.kind === 'character' ? (
            t('Featuring {name}', { name: match.label })
          ) : match.kind === 'story' ? (
            <>
              {t('Story')} · {highlight(match.label, query)}
            </>
          ) : (
            highlight(match.label, query)
          )}
          {match.count && match.count > 1 ? (
            <> · {t('{count} matching stories', { count: match.count })}</>
          ) : null}
        </span>
      ) : null;
    const selectEvent = (click: React.MouseEvent) => {
      if (selection.selecting) {
        click.preventDefault();
        selection.toggle(event.stories);
      }
    };
    const checkbox = (
      <DownloadCheckbox
        episodes={event.stories}
        label={t('Select {value0}', {
          value0: collectionTitle(event, titleLocale),
        })}
      />
    );
    const read = event.stories.filter((story) => isRead(data, story)).length;
    const downloaded = event.stories.filter((story) =>
      isInstalled(data, story),
    ).length;
    const downloadedMark = downloaded ? (
      <span className="downloaded-mark">
        <Download size={12} aria-hidden="true" />
        {downloaded === event.stories.length
          ? t('Downloaded')
          : t('{count} downloaded', { count: downloaded })}
      </span>
    ) : null;
    if (layout === 'table')
      return (
        <tr
          key={event.id}
          onContextMenu={contextMenu(target)}
          className={`event-row ${large ? 'virtual-event' : ''}`}
          style={{
            height: rowHeight,
            ...(start === undefined
              ? {}
              : { transform: `translateY(${start}px)` }),
          }}
        >
          <td>
            {checkbox}
            <Link
              onClick={selectEvent}
              aria-disabled={
                selection.selecting && !event.stories.some(selection.eligible)
                  ? true
                  : undefined
              }
              to={destination}
              state={{ from: location.pathname + location.search }}
            >
              {title}
              {detail}
            </Link>
            <small>{t(event.category)}</small>
            <DownloadSupportNotice episodes={event.stories} />
            {downloadedMark}
            <TextLanguages stories={event.stories} />
          </td>
          <td>
            {event.date ? (
              <time dateTime={event.date}>{event.date}</time>
            ) : (
              t('Release date unavailable')
            )}
          </td>
          <td>{event.stories.length}</td>
          <td>
            {t('{read} of {total} read', { read, total: event.stories.length })}
          </td>
          <td>
            <StoryActions {...target} />
          </td>
        </tr>
      );
    return (
      <li
        className={`event-row ${event.game === 'pjsk' ? 'pjsk-event-row' : ''}`}
        key={event.id}
        onContextMenu={contextMenu(target)}
      >
        {checkbox}
        <Link
          onClick={selectEvent}
          aria-disabled={
            selection.selecting && !event.stories.some(selection.eligible)
              ? true
              : undefined
          }
          to={destination}
          state={{ from: location.pathname + location.search }}
        >
          {cover ? (
            <EventCover
              className={`event-cover${event.game === 'pjsk' ? ' pjsk-event-cover' : ''}`}
              cover={cover}
            />
          ) : searching ? null : (
            <span className="event-number">
              {String(index + 1).padStart(2, '0')}
            </span>
          )}
          <span className="event-info">
            <span className="event-meta">
              {event.game === 'pjsk' ? (
                <PjskGroupMark group={event.stories[0]?.group} />
              ) : null}
              <small>
                {t(event.category)}
                {releaseOrder ? (
                  <>
                    {' '}
                    ·{' '}
                    {event.date ? (
                      <time dateTime={event.date}>{event.date}</time>
                    ) : (
                      t('Release date unavailable')
                    )}
                  </>
                ) : null}
              </small>
            </span>
            <h2 aria-label={searching ? target.title : undefined}>{title}</h2>
            {detail}
            <DownloadSupportNotice episodes={event.stories} />
            {downloadedMark}
            <span>
              {event.stories.length}{' '}
              {event.stories.length === 1 ? t('story') : t('stories')}
              {read ? t(' · {value0} read', { value0: read }) : ''}
              {event.branches.length
                ? t(' · {value0} side stories', {
                    value0: event.stories.length - event.main.length,
                  })
                : ''}
            </span>
            <SchoolMarks event={event} compact />
            <TextLanguages stories={event.stories} />
          </span>
        </Link>
        <StoryActions {...target} />
      </li>
    );
  };
  return (
    <CatalogWorkspace
      className={`catalog-page catalog-layout-${layout}${searching ? ' catalog-searching' : ''}`}
      style={{ '--game-accent': game.accent } as React.CSSProperties}
      title={game.name}
      sidebar={
        <>
          <div className="game-heading">
            <img
              className="catalog-game-art"
              alt=""
              src={gameArtwork(game.id)?.url}
            />
            <PageTitle title={game.name} />
          </div>
          <div className="view-filters">
            {(
              [
                ['all', 'All collections', Layers],
                ['unread', 'Unread', BookOpen],
                ['read', 'Read', CircleCheck],
                ['installed', 'Downloaded', HardDrive],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                aria-pressed={view === value}
                onClick={() => update('view', value)}
              >
                <Icon size={16} />
                {t(label)}
              </button>
            ))}
          </div>
          <div className="catalog-filters">
            <label>
              {t('Story type')}
              <select
                aria-label={
                  game.id === 'gfl1'
                    ? t('Story type')
                    : game.id === 'ba'
                      ? t('Story category')
                      : t('Event category')
                }
                value={
                  showEventTypes && eventType !== 'all'
                    ? `event:${eventType}`
                    : category
                }
                onChange={(e) =>
                  update(
                    game.id === 'gfl1' ? 'storyType' : 'category',
                    e.target.value,
                  )
                }
              >
                <option value="all">{t('All collections')}</option>
                {game.id === 'gfl1' ? (
                  <>
                    <option value="Main story">{t('Main story')}</option>
                    <option value="Event">{t('All Events')}</option>
                    {eventTypes.map((type) => {
                      const count = events.filter(
                        (event) =>
                          event.category === 'Event' &&
                          event.eventType === type.value,
                      ).length;
                      return (
                        <option
                          key={type.value}
                          value={`event:${type.value}`}
                          disabled={!count}
                        >
                          {t(type.label)} ({count})
                        </option>
                      );
                    })}
                  </>
                ) : (
                  categories
                    .filter(
                      (value) =>
                        value !== 'Unclassified' ||
                        category === value ||
                        events.some((event) => event.category === value),
                    )
                    .map((value) => (
                      <option key={value} value={value}>
                        {t(value)}
                        {game.id === 'ba'
                          ? t(' ({value0})', {
                              value0: events.filter(
                                (event) => event.category === value,
                              ).length,
                            })
                          : ''}
                      </option>
                    ))
                )}
              </select>
            </label>
            {game.id === 'pjsk' ? (
              <label>
                {t('Story group')}
                <select
                  aria-label={t('Story group')}
                  value={group ?? 'all'}
                  onChange={(e) => update('group', e.target.value)}
                >
                  <option value="all">{t('All groups')}</option>
                  {pjskGroups.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {game.id === 'ba' ? (
              <label>
                {t('School')}
                <select
                  aria-label={t('School')}
                  value={school}
                  onChange={(e) => update('school', e.target.value)}
                >
                  <option value="all">{t('All schools / affiliations')}</option>
                  {baSchools.map((s) => (
                    <option value={s.id} key={s.id}>
                      {s.name} ({schoolCounts.get(s.id) ?? 0})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <GettingStarted game={game.id} />
        </>
      }
    >
      <header className="catalog-content-heading">
        <h2>{game.id === 'ba' ? t('Collections') : t('Events')}</h2>
        <span className="muted" role="status" aria-atomic="true">
          {filtered.length.toLocaleString()}
        </span>
        {game.id === 'ba' && !examples && !selection.selecting && (
          <Link
            className="button"
            to={routeUrl(recent?.route ?? 'chronology')}
            state={{ from: location.pathname + location.search }}
          >
            <Route size={16} />
            {t('Reading routes')}
          </Link>
        )}
        <DownloadSelectionButton />
      </header>
      {resume && !selection.selecting ? (
        <Link
          className="catalog-resume"
          to={readerUrl(resume, recent, recent.route)}
        >
          <Play size={15} aria-hidden="true" />
          {t('Continue reading')}
          <span>{episodeTitle(resume, titleLocale)}</span>
        </Link>
      ) : null}
      <div className="catalog-toolbar">
        <label className="search-field">
          <Search size={17} />
          <SearchInput
            type="search"
            aria-label={t('Search events')}
            placeholder={
              game.id === 'ba'
                ? t('Search titles, characters or schools…')
                : t('Find an event or story…')
            }
            value={query}
            onValueChange={(value) => update('q', value)}
          />
        </label>
        <select
          aria-label={t('Event order')}
          value={sort}
          onChange={(e) => update('sort', e.target.value)}
        >
          {searching ? (
            <option value="relevance">{t('Best match')}</option>
          ) : null}
          <option value="story">{t('Source order')}</option>
          <option value="release">{t('Release order · oldest first')}</option>
          <option value="release-newest">
            {t('Release order · newest first')}
          </option>
          <option value="title">{t('Title · A–Z')}</option>
          <option value="title-desc">{t('Title · Z–A')}</option>
          <option value="progress">{t('Reading progress')}</option>
        </select>
        <CatalogLayout defaultLayout="grid" />
      </div>
      {releaseOrder && undated > 0 ? (
        <p className="muted release-order-note" role="note">
          {t(
            undated === 1
              ? '{count} collection has no release date in the imported source. Undated collections appear after dated releases, in source order.'
              : '{count} collections have no release date in the imported source. Undated collections appear after dated releases, in source order.',
            { count: undated },
          )}
        </p>
      ) : null}
      {!filtered.length ? (
        <EmptyState
          action={
            !events.length && !examples && game.id !== 'gfl2' ? (
              <Link className="button primary-button" to="/downloads/storage">
                {t('Live story discovery')}
              </Link>
            ) : matches?.size ? (
              <button className="button" onClick={clearFilters}>
                {t('Clear filters')}
              </button>
            ) : searching && events.length ? (
              <button className="button" onClick={() => update('q', '')}>
                {t('Clear search')}
              </button>
            ) : undefined
          }
          title={
            searching && events.length
              ? t('No results for “{query}”', { query: query.trim() })
              : missingCategory
                ? t('No imported stories in this category')
                : missingSchool
                  ? t('No imported stories for this school')
                  : !events.length && !examples
                    ? t('No events imported yet')
                    : t('No matching events')
          }
        >
          {matches?.size
            ? t('Other collections match. Clear the filters to see them.')
            : searching && events.length && game.id === 'ba'
              ? t(
                  'Try a character name, school or part of a title in English or Japanese.',
                )
              : missingCategory
                ? t(
                    '{value0} content has not been imported yet. Choose another category to read the available stories.',
                    { value0: category },
                  )
                : missingSchool
                  ? t(
                      'No stories featuring this school have been imported yet. Choose another school to browse the available collection.',
                    )
                  : !events.length && !examples
                    ? t(
                        game.id === 'gfl2'
                          ? 'Prepare a local library to read these stories.'
                          : 'Check for story updates in Downloads to populate this catalog.',
                      )
                    : game.id === 'pjsk'
                      ? t('Try another title, category or group.')
                      : t('Try another title or category.')}
        </EmptyState>
      ) : (
        <div
          className="catalog-scroll"
          style={{ '--grid-columns': columns } as React.CSSProperties}
          ref={scroll}
          onScroll={(e) => scrollPositions.set(key, e.currentTarget.scrollTop)}
          aria-label={t('Events')}
        >
          {layout === 'table' ? (
            <table className="event-table">
              <thead>
                <tr>
                  <th
                    scope="col"
                    aria-sort={
                      sort === 'title'
                        ? 'ascending'
                        : sort === 'title-desc'
                          ? 'descending'
                          : 'none'
                    }
                  >
                    <button
                      onClick={() =>
                        update(
                          'sort',
                          sort === 'title' ? 'title-desc' : 'title',
                        )
                      }
                    >
                      {t('Title')}
                    </button>
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sort === 'release'
                        ? 'ascending'
                        : sort === 'release-newest'
                          ? 'descending'
                          : 'none'
                    }
                  >
                    <button
                      onClick={() =>
                        update(
                          'sort',
                          sort === 'release' ? 'release-newest' : 'release',
                        )
                      }
                    >
                      {t('Release')}
                    </button>
                  </th>
                  <th scope="col">{t('Stories')}</th>
                  <th
                    scope="col"
                    aria-sort={sort === 'progress' ? 'descending' : 'none'}
                  >
                    <button onClick={() => update('sort', 'progress')}>
                      {t('Read')}
                    </button>
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t('Downloads')}</span>
                  </th>
                </tr>
              </thead>
              <tbody
                style={
                  large
                    ? { height: virtual.getTotalSize(), position: 'relative' }
                    : undefined
                }
              >
                {large
                  ? virtual
                      .getVirtualItems()
                      .map((item) => render(item.index, item.start))
                  : filtered.map((_, index) => render(index))}
              </tbody>
            </table>
          ) : (
            <ol
              className={`event-list collection-${layout}${large ? ' collection-virtual' : ''}`}
              style={
                large
                  ? { height: virtual.getTotalSize(), position: 'relative' }
                  : undefined
              }
            >
              {large
                ? virtual.getVirtualItems().map((item) => (
                    <li
                      key={item.key}
                      className="virtual-collection-row"
                      data-index={item.index}
                      ref={virtual.measureElement}
                      style={{ transform: `translateY(${item.start}px)` }}
                    >
                      <ol
                        className={`event-list collection-${layout}`}
                        start={item.index * columns + 1}
                      >
                        {Array.from(
                          { length: columns },
                          (_, column) => item.index * columns + column,
                        )
                          .filter((index) => index < filtered.length)
                          .map((index) => render(index))}
                      </ol>
                    </li>
                  ))
                : filtered.map((_, index) => render(index))}
            </ol>
          )}
        </div>
      )}
    </CatalogWorkspace>
  );
}
