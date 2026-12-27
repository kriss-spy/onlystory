import { memo, useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bookmark as BookmarkIcon, Search, Trash2 } from 'lucide-react';
import { episodeById, gameById } from '../content';
import type { Bookmark, Episode } from '../model';
import { readerUrl } from '../reading-routes';
import { useStore } from '../store';
import { EmptyState, IconButton } from '../components/Primitives';
import { PageTitle } from '../components/Shell';
import { useI18n } from '../i18n';

export function BookmarksPage() {
  const { t } = useI18n();
  const { data, userCatalog, setData, notify } = useStore();
  const [query, setQuery] = useState('');
  // episodeById reads the merged catalog, which can change after sync.
  const bookmarks = useMemo(
    () =>
      data.bookmarks
        .map((item) => {
          const episode = episodeById(item.episodeId);
          const search =
            `${item.label} ${episode?.title ?? ''} ${gameById(episode?.game)?.name ?? ''}`.toLowerCase();
          return { item, episode, search };
        })
        .sort((a, b) => b.item.createdAt.localeCompare(a.item.createdAt)),
    [data.bookmarks, userCatalog],
  );
  const needle = query.toLowerCase();
  const items = bookmarks.filter(({ search }) => search.includes(needle));
  const remove = useCallback(
    (item: Bookmark) => {
      setData((old) => ({
        ...old,
        bookmarks: old.bookmarks.filter((b) => b.id !== item.id),
      }));
      notify(t('Bookmark removed.'), {
        label: t('Undo'),
        run: () =>
          setData((old) => ({
            ...old,
            bookmarks: old.bookmarks.some((b) => b.id === item.id)
              ? old.bookmarks
              : [...old.bookmarks, item],
          })),
      });
    },
    [setData, notify, t],
  );
  return (
    <main className="page">
      <PageTitle eyebrow={t('YOUR COLLECTION')} title={t('Saved passages')}>
        <p>{t('A line worth returning to, with its story branch intact.')}</p>
      </PageTitle>
      <label className="search-field">
        <Search size={17} />
        <input
          type="search"
          aria-label={t('Search bookmarks')}
          placeholder={t('Find a passage or episode…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {!items.length ? (
        <EmptyState
          title={
            query ? t('No matching bookmarks') : t('Nothing bookmarked yet')
          }
          action={
            !query ? (
              <Link className="button primary-button" to="/games">
                {t('Browse the library')}
              </Link>
            ) : undefined
          }
        >
          {query
            ? t('Try another word or episode title.')
            : t('Use the bookmark icon or B while reading to keep a passage.')}
        </EmptyState>
      ) : (
        <div className="bookmark-list">
          {items.map(({ item, episode }) => (
            <BookmarkCard
              key={item.id}
              item={item}
              episode={episode}
              onRemove={remove}
            />
          ))}
        </div>
      )}
    </main>
  );
}

const BookmarkCard = memo(function BookmarkCard({
  item,
  episode,
  onRemove,
}: {
  item: Bookmark;
  episode: Episode | undefined;
  onRemove: (item: Bookmark) => void;
}) {
  const { t, locale } = useI18n();
  if (!episode)
    return (
      <article className="bookmark-item">
        <BookmarkIcon size={18} />
        <div>
          <strong>{item.label}</strong>
          <p className="muted">
            {t(
              'This episode is not in the current library. Its bookmark is preserved.',
            )}
          </p>
        </div>
      </article>
    );
  return (
    <article className="bookmark-item">
      <BookmarkIcon size={18} />
      <Link
        to={readerUrl(episode, item.snapshot, item.snapshot.route)}
        state={{ from: '/bookmarks' }}
      >
        <small>
          {gameById(episode.game)?.shortName} · {episode.title}
        </small>
        <p>{item.label}</p>
        <span className="field-note">
          {Object.keys(item.snapshot.frames.at(-1)!.answers).length
            ? t('Branch included')
            : t('Story opening')}{' '}
          · {new Date(item.createdAt).toLocaleDateString(locale)}
        </span>
      </Link>
      <IconButton label={t('Remove bookmark')} onClick={() => onRemove(item)}>
        <Trash2 size={17} />
      </IconButton>
    </article>
  );
});
