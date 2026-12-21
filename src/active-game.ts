import { allEpisodes, gameById } from './content';
import type { GameId } from './model';

const key = 'onlystory.active-game';

export function activeGame() {
  try {
    const saved = gameById(localStorage.getItem(key) ?? undefined);
    if (saved) return saved.id;
  } catch {
    // Private browsing may disable storage.
  }
  return (
    allEpisodes().find(
      (episode) => episode.origin === 'game' && !episode.preview,
    )?.game ?? 'pjsk'
  );
}

export function rememberGame(game: GameId) {
  try {
    localStorage.setItem(key, game);
  } catch {
    // Catalog links still work without persistence.
  }
}
