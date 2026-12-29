import { addChineseCaptions } from '../../playback/ba/cutscene';
import type { Episode } from '../../model';
import type { BaProgram } from '../../playback/ba/types';
import type { BaLiveRecipe, DynamicRecipeRecord } from '../user-catalog';
import {
  liveEnglishCheck,
  liveEnglishOverlayCheck,
  localizeBaChapter,
  localizeBaChinese,
} from '../../../scripts/ba-localization.mjs';
import { applyBaSourceCorrections } from '../../playback/ba/source-corrections';

export async function setGlobalLanguages(
  episodes: Episode[],
  recipes: Record<string, DynamicRecipeRecord>,
) {
  const checks = new Map<
    NonNullable<BaLiveRecipe['cachedCharacters']>,
    ReturnType<typeof liveEnglishCheck>
  >();
  let start = performance.now();
  for (const episode of episodes) {
    const recipe = recipes[episode.id];
    if (
      (recipe?.kind !== 'ba-live' && recipe?.kind !== 'ba-local') ||
      recipe.region !== 'gl'
    )
      continue;
    if (recipe.englishVerified !== undefined) continue;
    const { cachedSource, cachedCharacters } = recipe;
    if (!cachedSource || !cachedCharacters) continue;
    let check = checks.get(cachedCharacters);
    if (!check) {
      check = liveEnglishCheck(cachedCharacters);
      checks.set(cachedCharacters, check);
    }
    recipe.englishVerified = check(cachedSource);
    episode.textLocales = recipe.englishVerified ? ['ja', 'en'] : ['ja'];
    if (performance.now() - start > 25) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
}

type Recipes = Record<string, DynamicRecipeRecord>;

// Work on a pending catalog so no partially checked translations become
// visible if a sync is cancelled. Keep the JP graph, rows and assets intact.
export async function attachJapanEnglish(
  episodes: Episode[],
  recipes: Recipes,
  global: { episodes: Episode[]; recipes: Recipes },
) {
  const continuations = new Map(
    global.episodes.map((e) => [e.id, e.content?.continuation]),
  );
  const checks = new Map<
    NonNullable<BaLiveRecipe['cachedCharacters']>,
    ReturnType<typeof liveEnglishOverlayCheck>
  >();
  let start = performance.now();
  for (const episode of episodes) {
    const jp = recipes[episode.id];
    if (
      (jp?.kind !== 'ba-live' && jp?.kind !== 'ba-local') ||
      jp.region !== 'jp' ||
      jp.englishVerified ||
      !jp.cachedSource
    )
      continue;
    const id = 'ba-gl-' + jp.group;
    const gl = global.recipes[id];
    if (
      (gl?.kind !== 'ba-live' && gl?.kind !== 'ba-local') ||
      gl.region !== 'gl' ||
      !gl.cachedSource ||
      !gl.cachedCharacters
    )
      continue;
    const part = episode.content?.continuation;
    const other = continuations.get(id);
    if (part?.group !== other?.group || part?.offset !== other?.offset)
      continue;
    const names = gl.cachedCharacters;
    let check = checks.get(names);
    if (!check) {
      check = liveEnglishOverlayCheck(names);
      checks.set(names, check);
    }
    const englishText = check(jp.cachedSource, gl.cachedSource);
    if (englishText) {
      recipes[episode.id] = {
        ...jp,
        englishVerified: true,
        englishCharacters: names,
        cachedSource: { ...jp.cachedSource, englishText },
      };
      episode.textLocales = jp.cachedSource.chinese
        ? ['ja', 'en', 'zh-CN']
        : ['ja', 'en'];
    }
    if (performance.now() - start > 25) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
}

export function japanEnglishSource(recipe: BaLiveRecipe) {
  const source = recipe.cachedSource;
  const text = source?.englishText;
  if (
    !source ||
    !text ||
    text.length !== source.content.length ||
    !recipe.englishCharacters
  )
    return;
  return {
    source: {
      GroupId: source.GroupId,
      content: source.content.map((row, i) => ({ ...row, TextEn: text[i] })),
    },
    names: recipe.englishCharacters,
  };
}

// Older downloads already contain the Japanese graph and media. Apply the
// translation only to matching installed rows, leaving cache and saves intact.
export function restoreLiveTranslation(
  chapter: Episode,
  program: BaProgram,
  recipe: DynamicRecipeRecord | undefined,
  locale: 'en' | 'zh-CN',
) {
  if (
    (recipe?.kind !== 'ba-live' && recipe?.kind !== 'ba-local') ||
    !recipe.cachedSource ||
    !recipe.cachedCharacters
  )
    return false;
  try {
    const source = recipe.cachedSource;
    if (
      source.GroupId !== recipe.group ||
      chapter.id !== 'ba-' + recipe.region + '-' + source.GroupId
    )
      return false;
    const corrected = applyBaSourceCorrections(
      source as {
        GroupId: number;
        content: { ScriptKr: string; TextJp: string; SelectionGroup: number }[];
      },
    );
    const seen = new Set<number>();
    for (const [i, step] of program.steps.entries()) {
      const passage = chapter.nodes[i].source;
      if (passage && step.rows.at(-1)?.row !== passage.row) return false;
      for (const row of [...step.rows, ...(step.afterRows ?? [])]) {
        const original = corrected.content[row.row];
        if (
          !original ||
          seen.has(row.row) ||
          row.GroupId !== source.GroupId ||
          original.SelectionGroup !== row.SelectionGroup ||
          original.TextJp !== row.TextJp ||
          original.ScriptKr !== row.ScriptKr
        )
          return false;
        seen.add(row.row);
      }
    }
    if (seen.size !== source.content.length) return false;
    if (locale === 'zh-CN') {
      if (recipe.region !== 'jp' || !source.chinese) return false;
      const localized = localizeBaChinese(
        { nodes: structuredClone(chapter.nodes) },
        source,
        source.chinese,
      );
      chapter.nodes = localized.nodes;
      program.rowLocales = { ...program.rowLocales, ...localized.rowLocales };
      addChineseCaptions(program.assets, source.chinese.captions);
      return true;
    }
    const english =
      recipe.region === 'jp'
        ? japanEnglishSource(recipe)
        : { source, names: recipe.cachedCharacters };
    if (!english) return false;
    const localized = localizeBaChapter(
      { nodes: structuredClone(chapter.nodes) },
      source,
      english.source,
      english.names,
    );
    chapter.nodes = localized.nodes;
    program.rowLocales = { ...program.rowLocales, ...localized.rowLocales };
    return true;
  } catch {
    return false;
  }
}
