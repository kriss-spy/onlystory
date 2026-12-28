import { StoryLimitations } from '../components/StoryLimitations';
import { memo, useLayoutEffect, useRef } from 'react';
import {
  Link,
  Navigate,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { Check, ChevronRight, Search, Route } from 'lucide-react';
import { CatalogWorkspace } from '../components/CatalogWorkspace';
import { SearchInput } from '../components/SearchInput';
import { EmptyState } from '../components/Primitives';
import { episodeById } from '../content';
import { episodeTitle, storyTitles } from '../localized-titles';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import { gamePreferences, isRead } from '../model';
import { matchesSearch } from '../search';
import {
  prerequisites,
  readerUrl,
  resolveGroup,
  routeId,
  routeNames,
  routes,
  routeUrl,
  routeVersion,
  type Range,
} from '../reading-routes';
import '../reading-routes.css';

export function ReadingRoutePage() {
  const { data, userCatalog } = useStore();
  return <ReadingRoute data={data} userCatalog={userCatalog} />;
}

const ReadingRoute = memo(function ReadingRoute({
  data,
  userCatalog,
}: Pick<ReturnType<typeof useStore>, 'data' | 'userCatalog'>) {
  const { t } = useI18n();
  const id = routeId(useParams().route);
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const locale = gamePreferences(data.preferences, 'ba').catalogLocale;
  const requested = Number(params.get('at'));
  // Older route links can point directly at a now-merged battle ending.
  const parent =
    requested &&
    userCatalog.episodes.find(
      (e) => e.content?.continuation?.group === requested,
    );
  const at = parent ? Number(parent.id.split('-').at(-1)) : requested;
  const query = params.get('q') ?? '';
  const current = useRef<HTMLElement>(null);
  function markCurrent(node: HTMLElement | null) {
    current.current = node;
  }
  useLayoutEffect(() => {
    if (at && !query) current.current?.scrollIntoView({ block: 'center' });
  }, [at, id, query]);
  if (!id) return <Navigate replace to={routeUrl('chronology')} />;
  const route = routes[id];
  const back =
    typeof state?.from === 'string' && /^\/games\/ba(\?|$)/.test(state.from)
      ? state.from
      : '/games/ba';
  const lookup = (group: number) =>
    resolveGroup(group, episodeById, userCatalog.syncState.ba?.region);
  const title = (s: Range) => (locale === 'en' ? s.english : s.title);
  const linked = (group: number) =>
    route.steps[route.positions.get(group)!]?.section;
  const sections = route.ranges
    .map((section, index) => {
      const whole =
        !query ||
        matchesSearch(query, [
          section.title,
          section.english,
          section.label,
          section.english.includes('Final:') ? 'Vol F Volume Final' : undefined,
        ]);
      const rows = section.groups
        .map((group) => ({ group, episode: lookup(group) }))
        .filter(
          ({ group }, i, all) =>
            all[i - 1]?.episode?.content?.continuation?.group !== group,
        )
        .map((row, i) => ({ ...row, i }));
      const visible = whole
        ? rows
        : rows.filter(({ episode, group }) =>
            matchesSearch(query, [
              String(group),
              ...(episode ? storyTitles(episode) : []),
            ]),
          );
      return { section, index, rows, visible };
    })
    .filter(({ visible }) => visible.length);
  const missing = sections.some(({ rows }) => rows.some((row) => !row.episode));
  return (
    <CatalogWorkspace
      className="reading-route"
      title={t('Reading routes')}
      back={back}
      sidebar={
        <>
          <h1>
            <Route size={20} />
            {t('Reading routes')}
          </h1>
          <nav aria-label={t('Reading routes')} className="route-choices">
            {[routes.chronology, routes.main].map((other) => (
              <Link
                to={routeUrl(
                  other.id,
                  other.positions.has(at) ? at : undefined,
                )}
                key={other.id}
                aria-current={other.id === id ? 'page' : undefined}
                state={{ from: back }}
              >
                {t(routeNames[other.id])}
              </Link>
            ))}
          </nav>
          <p className="muted">
            {t('Game prerequisites guide the order. You can start anywhere.')}
          </p>
        </>
      }
    >
      <header className="catalog-content-heading">
        <h2>{t(routeNames[id])}</h2>
        <Link
          className="text-link route-toggle"
          to={routeUrl(id === 'chronology' ? 'main' : 'chronology')}
          state={{ from: back }}
        >
          {t(routeNames[id === 'chronology' ? 'main' : 'chronology'])}
        </Link>
      </header>
      <p className="route-source">
        {t('Curated from JP scenario and event tables · {version}', {
          version: routeVersion,
        })}
        {id === 'chronology' && (
          <>
            {' '}
            ·{' '}
            <a
              href="https://steamcommunity.com/sharedfiles/filedetails/?id=3573062837"
              target="_blank"
              rel="noreferrer"
            >
              {t('Community guide')}
            </a>{' '}
            {t('(selected events and group stories)')}
          </>
        )}
      </p>
      <div className="catalog-toolbar">
        <label className="search-field">
          <Search size={17} />
          <SearchInput
            type="search"
            aria-label={t('Search stories')}
            placeholder={t('Find an event or story…')}
            value={query}
            onValueChange={(value) => {
              const next = new URLSearchParams(params);
              if (value) next.set('q', value);
              else next.delete('q');
              setParams(next, { replace: true, state });
            }}
          />
        </label>
      </div>
      {missing && (
        <p className="route-sync">
          <Link to="/downloads/storage">
            {t('Sync Blue Archive to add missing stories')}
          </Link>
        </p>
      )}
      <div className="event-outline" key={id}>
        {!sections.length && <EmptyState title={t('No matching stories')} />}
        {sections.map(({ section, index, rows, visible }) => {
          const active = section.groups.includes(at);
          const open = active || !!query;
          const anyAvailable = visible.some(({ episode }) => episode);
          const after = prerequisites[section.groups[0]];
          const read = rows.filter(
            ({ episode }) => episode && isRead(data, episode),
          ).length;
          return (
            <div
              key={section.groups[0]}
              className={'route-section route-' + section.kind}
              ref={active && !anyAvailable ? markCurrent : null}
            >
              <button
                aria-expanded={open}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  if (query) next.delete('q');
                  if (active && !query) next.delete('at');
                  else next.set('at', String(section.groups[0]));
                  setParams(next, { replace: true, state });
                }}
              >
                <span className="route-number">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span>
                  <small>
                    {t(
                      section.kind === 'event'
                        ? 'Event'
                        : section.kind === 'group'
                          ? 'Group story'
                          : 'Main story',
                    )}
                    {section.label &&
                      ' · ' + t('Episode {range}', { range: section.label })}
                  </small>
                  <strong>{title(section)}</strong>
                </span>
                <small>
                  {read}/{rows.length}
                </small>
                <ChevronRight size={16} />
              </button>
              {open && (
                <div className="route-stories">
                  {after?.length > 1 && (
                    <p className="muted">
                      {t('Requires in game')} ·{' '}
                      {after.map((group) => title(linked(group))).join(' + ')}
                    </p>
                  )}
                  {!anyAvailable ? (
                    <Link to="/downloads/storage">
                      {t('Sync Blue Archive to add missing stories')}
                    </Link>
                  ) : (
                    visible.map(({ group, episode, i }) =>
                      episode ? (
                        <Link
                          key={group}
                          to={readerUrl(episode, data.saves[episode.id], id)}
                          state={{
                            from: routeUrl(id, group),
                            catalogFrom: back,
                          }}
                          data-story-id={episode.id}
                          aria-current={at === group ? 'step' : undefined}
                          ref={at === group ? markCurrent : null}
                        >
                          <small>{i + 1}</small>
                          <span>
                            {episodeTitle(episode, locale)}{' '}
                            <StoryLimitations data={data} episode={episode} />
                          </span>
                          {isRead(data, episode) && (
                            <Check aria-label={t('Read')} size={16} />
                          )}
                        </Link>
                      ) : (
                        <span
                          key={group}
                          ref={at === group ? markCurrent : null}
                        >
                          <small>{i + 1}</small>
                          {t('Not in catalog')} · {group}
                        </span>
                      ),
                    )
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </CatalogWorkspace>
  );
});
