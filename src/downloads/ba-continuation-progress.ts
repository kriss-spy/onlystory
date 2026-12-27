import type { AppData, Bookmark, Episode, ReadingSave } from '../model';

// The source rows keep their original order. Only the continuation's row
// numbers change, and the opening script's synthetic end card disappears.
export function migrateContinuationProgress(
  data: AppData,
  episodes: Episode[],
): AppData {
  for (const episode of episodes) {
    const part = episode.content?.continuation;
    if (!part) continue;
    const id = episode.id;
    const prefixEnd = id.lastIndexOf('-') + 1;
    const oldId = id.slice(0, prefixEnd) + part.group;
    // A standalone part no longer has a catalog entry. Keep its cached
    // files intact, but don't count it as another offline story.
    if (data.installed[oldId]) {
      const installed = { ...data.installed };
      delete installed[oldId];
      const installations = { ...data.installations };
      if (!installed[id] && episode.dynamicSource?.kind === 'ba-live') {
        installations[id] = {
          ...(installations[id] ?? { files: [], voices: [] }),
          repairPending: true,
        };
      }
      data = { ...data, installed, installations };
    }
    const group = id.slice(prefixEnd);
    const first = data.saves[id];
    const second = data.saves[oldId];
    const oldEnd = (save: ReadingSave) =>
      save.frames.length > 1 &&
      save.frames.at(-1)?.node === group + ':end' &&
      !save.frames.some(
        ({ node }) => Number(node.split(':')[1]) >= part.offset,
      );
    const needsMigration = (point: Bookmark) =>
      point.episodeId === oldId ||
      (point.episodeId === id && oldEnd(point.snapshot));
    if (
      !second &&
      !data.readStatus[oldId] &&
      !(first && oldEnd(first)) &&
      !data.bookmarks.some(needsMigration) &&
      !data.checkpoints.some(needsMigration)
    )
      continue;

    const shift = (node: string) =>
      node === part.group + ':end'
        ? group + ':end'
        : group + ':' + (part.offset + Number(node.split(':')[1]));
    const opening = first && oldEnd(first) ? first : undefined;
    const prefix = opening?.frames.slice(0, -1) ?? [];
    const migrate = (save: ReadingSave): ReadingSave => {
      if (save.episodeId === id)
        return { ...save, frames: save.frames.slice(0, -1), completed: false };
      return {
        ...save,
        episodeId: id,
        frames: [
          ...prefix,
          ...save.frames.map(({ node, answers }) => ({
            node: shift(node),
            answers: {
              ...opening?.frames.at(-1)?.answers,
              ...Object.fromEntries(
                Object.entries(answers).map(([key, value]) => [
                  shift(key),
                  value,
                ]),
              ),
            },
          })),
        ],
        seen: [...new Set([...(opening?.seen ?? []), ...save.seen.map(shift)])],
      };
    };
    const point = (item: Bookmark) =>
      needsMigration(item)
        ? { ...item, episodeId: id, snapshot: migrate(item.snapshot) }
        : item;
    const checkpoints = data.checkpoints.map(point);
    // An unfinished opening and a separate continuation can have independent
    // paths. Keep the opening available without inventing missing answers.
    if (first && !opening && second)
      checkpoints.push({
        id: oldId + '-' + first.updatedAt,
        label: episode.title,
        episodeId: id,
        snapshot: first,
        createdAt: first.updatedAt,
      });
    const saves = { ...data.saves };
    const readStatus = { ...data.readStatus };
    if (second) saves[id] = migrate(second);
    else if (opening) saves[id] = migrate(opening);
    if (readStatus[oldId]) readStatus[id] = readStatus[oldId];
    else if (opening || second) delete readStatus[id];
    delete saves[oldId];
    delete readStatus[oldId];
    data = {
      ...data,
      saves,
      readStatus,
      bookmarks: data.bookmarks.map(point),
      checkpoints,
    };
  }
  return data;
}
