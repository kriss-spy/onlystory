import type { Episode } from '../../model';
import { isBaImport, isDynamicBa } from '../providers';
import { getDynamicRecipe } from '../user-catalog';

export function canRepairBa(episode: Episode) {
  const desktop = window.onlystoryDesktop;
  if (!desktop || !isBaImport(episode) || episode.game !== 'ba') return false;
  if (!isDynamicBa(episode))
    return !!(desktop.prepareOriginal || desktop.readOriginal);
  const recipe = getDynamicRecipe(episode.id);
  return !!(
    recipe?.kind === 'ba-live' &&
    recipe.resourceBaseUrl &&
    recipe.mediaCatalogUrl &&
    recipe.cachedSource &&
    recipe.cachedCharacters &&
    desktop.fetchAllowlisted &&
    desktop.prepareCatalogAsset
  );
}
