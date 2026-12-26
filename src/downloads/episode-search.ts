import { gameById } from '../fixtures';
import { titleSearchValues } from '../localized-titles';
import type { Episode } from '../model';
import { normalizeSearch } from '../search';

// Catalog updates replace episodes, even when an ID stays the same. All display
// languages are indexed together, but case folding uses the runtime locale.
const titles = new WeakMap<Episode, { locale: string; text: string }>();

export function downloadMatcher(query: string) {
  const terms = normalizeSearch(query).split(' ');
  const locale = new Intl.Collator().resolvedOptions().locale;
  return (episode: Episode) => {
    let entry = titles.get(episode);
    if (entry?.locale !== locale) {
      const game = gameById(episode.game);
      const text = normalizeSearch(
        [...titleSearchValues(episode), game?.name, game?.shortName]
          .filter(Boolean)
          .join(' '),
      );
      entry = { locale, text };
      titles.set(episode, entry);
    }
    return terms.every((term) => entry.text.includes(term));
  };
}
