import type { Episode } from '../model';
import type { DynamicRecipeRecord } from './user-catalog';
type ScenarioRow = Record<string, unknown>;

export function mergeEventRows(
  first: ScenarioRow[],
  second: ScenarioRow[],
): ScenarioRow[] {
  if (!first.length || !second.length) return [...first, ...second];

  // The compiler checks every row against the chapter group and builds node
  // IDs from row positions. Keep the opening wait at the same relative offset.
  const continuation: ScenarioRow[] = second.map((row) => ({
    ...row,
    GroupId: first[0].GroupId,
  }));
  // A standalone script originally started on an empty stage. Clear actors
  // and captions without adding a row that would shift save offsets.
  continuation[0].ScriptKr = `#all;hide\n#clearST\n${second[0].ScriptKr}`;
  return [...first, ...continuation];
}

// Older catalog snapshots contain only script rows. Preserve the verified
// two-part stage and scenario links that don't follow the numbered chapter
// convention (epilogues, a raid and an after-story).
const existingPairs = new Map([
  [10031080, 10031081],
  [10034080, 10034081],
  [10037110, 10037115],
  [10052020, 10052030],
  [10058150, 10058155],
]);

function hasTitle(rows: ScenarioRow[]) {
  return rows.some(
    (row) =>
      String(row.ScriptKr ?? '').includes('#title;') &&
      typeof row.TextJp === 'string' &&
      row.TextJp.trim(),
  );
}

export function joinEventChapters(
  episodes: Episode[],
  recipes: Record<string, DynamicRecipeRecord>,
  eventPairs: ReadonlyMap<number, number> = new Map(),
) {
  const events = new Map<string, Episode[]>();
  for (const episode of episodes) {
    const key = episode.collectionId;
    if (episode.game !== 'ba' || !key || !/^ba-(jp|gl)-event-\d+$/.test(key))
      continue;
    const items = events.get(key) ?? [];
    items.push(episode);
    events.set(key, items);
  }
  const removed = new Set<Episode>();
  for (const event of events.values()) {
    event.sort((a, b) => a.order - b.order);
    let skipped = 0;
    for (const [i, part] of event.entries()) {
      const parent = event[i - 1];
      if (skipped) part.order -= skipped;
      const second = recipes[part.id];
      if (
        (second?.kind !== 'ba-live' && second?.kind !== 'ba-local') ||
        !second.cachedSource?.content.length ||
        hasTitle(second.cachedSource.content)
      )
        continue;

      // Untitled side stories and entire events without title cards must
      // remain accessible without implying an invented numbered chapter.
      if (/^Episode \d+$/.test(part.title))
        part.title = 'イベントストーリー ' + part.order;
      if (
        !parent?.content ||
        !part.content ||
        parent.content.continuation ||
        removed.has(parent) ||
        parent.order + 1 !== part.order
      )
        continue;
      const first = recipes[parent.id];
      if (
        first?.kind !== second.kind ||
        !first.cachedSource?.content.length ||
        first.region !== second.region ||
        first.gameVersion !== second.gameVersion
      )
        continue;
      const group = first.group,
        continuation = second.group;
      if (!hasTitle(first.cachedSource.content)) continue;
      // Numbered events use x0 for the introductory script and x5 after
      // battle. Events 811 and 815 lack complete stage links. Require the
      // same numbered slot as well as a titled chapter followed by no title.
      // Restrict this fallback to audited groups. Future releases must
      // provide the actual scenario or front/back stage mapping above.
      const numbered =
        group >= 10000000 &&
        group < 10061000 &&
        /^第[０-９0-9]+話/.test(parent.title) &&
        group % 10 === 0 &&
        continuation === group + 5;
      const linked = eventPairs.get(group) ?? existingPairs.get(group);
      if (linked !== undefined ? linked !== continuation : !numbered) continue;
      const rows = first.cachedSource.content;
      const count = parent.content.count + part.content.count;
      // Old installations only contain the opening section. Give the combined
      // text and scene distinct URLs so installation verification can repair them.
      const contentUrl = first.contentUrl + '?through=' + continuation;
      const sceneUrl = first.sceneUrl + '?through=' + continuation;
      parent.content = {
        ...parent.content,
        count,
        url: contentUrl,
        sceneUrl,
        continuation: { group: continuation, offset: rows.length },
      };
      parent.assets = [contentUrl, sceneUrl];
      parent.minutes = Math.max(1, Math.ceil(count / 25));
      parent.description = parent.description.replace(
        /^\d+ passages/,
        count + ' passages',
      );
      const englishText =
        first.cachedSource.englishText &&
        second.cachedSource.englishText &&
        first.englishCharacters === second.englishCharacters
          ? [
              ...first.cachedSource.englishText,
              ...second.cachedSource.englishText,
            ]
          : undefined;
      recipes[parent.id] = {
        ...first,
        // Check the combined chapter against both original CN groups.
        chineseChecked: undefined,
        // A legacy catalog may have verified the two parts separately.
        englishVerified:
          first.region === 'jp'
            ? !!englishText
            : first.englishVerified && second.englishVerified,
        contentUrl,
        sceneUrl,
        cachedSource: {
          GroupId: group,
          content: mergeEventRows(rows, second.cachedSource.content),
          englishText,
        },
      };
      delete recipes[part.id];
      removed.add(part);
      skipped++;
    }
  }
  return removed.size ? episodes.filter((e) => !removed.has(e)) : episodes;
}

// Global ships internal playback tests among unmapped story scripts.
// Require both the observed test identifiers and untranslated test markers.
// A future localized replacement must remain discoverable.
const globalTestGroups = new Set([10, 14, 15, 16, 42, 54, 81, 90]);
function nonStory(region: string, group: number, rows: ScenarioRow[]) {
  if (
    !rows.length ||
    rows.some((row) =>
      [row.TextJp, row.TextEn, row.TextTh, row.TextTw].some(
        (value) => typeof value === 'string' && value.trim(),
      ),
    )
  )
    return false;
  if (
    rows.every(
      (row) => typeof row.ScriptKr === 'string' && !row.ScriptKr.trim(),
    )
  )
    return true;
  return (
    region === 'gl' &&
    globalTestGroups.has(group) &&
    rows.some((row) => String(row.ScriptKr).includes('테스트'))
  );
}

// A zero text count is also valid for movie, touch and timeline scripts.
// Ask the production compiler before omitting an unmapped group.
export async function removeEmptyBaGroups(
  episodes: Episode[],
  recipes: Record<string, DynamicRecipeRecord>,
  skipped: string[] = [],
) {
  const candidates = episodes.filter(
    (e) =>
      e.game === 'ba' &&
      e.category === 'Unclassified' &&
      e.content?.count === 0,
  );
  if (!candidates.length) return episodes;
  const { compileStory } = await import('../../scripts/ba-story.mjs');
  const removed = new Set<Episode>();
  for (const episode of candidates) {
    const recipe = recipes[episode.id];
    if (
      (recipe?.kind !== 'ba-live' && recipe?.kind !== 'ba-local') ||
      !recipe.cachedSource
    )
      continue;
    if (nonStory(recipe.region, recipe.group, recipe.cachedSource.content)) {
      removed.add(episode);
      skipped.push(episode.id);
      delete recipes[episode.id];
      continue;
    }
    try {
      compileStory(recipe.cachedSource, recipe.cachedCharacters, {
        tolerant: true,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== 'BA import: no Japanese passages'
      )
        continue;
      removed.add(episode);
      skipped.push(episode.id);
      delete recipes[episode.id];
    }
  }
  return removed.size ? episodes.filter((e) => !removed.has(e)) : episodes;
}
