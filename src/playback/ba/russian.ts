import { strFromU8, unzipSync } from 'fflate';
import type { Episode } from '../../model';
import type { BaProgram } from './types';
import { localizeBaRussian } from '../../../scripts/ba-localization.mjs';
import { correctedRussianRow } from './russian-corrections.ts';
import { russianSourceHash } from './russian-source.ts';
import sources from './russian-sources.json' with { type: 'json' };
import spec from '../../../desktop/ba-russian.json' with { type: 'json' };
import { sha256 } from '../../downloads/ba/output-cache.mjs';

type Strings = Record<string, string>;
interface Index {
  groups: number[];
  names: Strings;
  titles: Strings;
  collections: Strings;
}
const hashes: Record<string, string[]> = sources.hashes;
const aliases: Strings = sources.aliases;

export interface RussianRelease {
  version: string;
  sha256: string;
  bytes: number;
}

function read<T>(zip: Uint8Array, key: string): T {
  const name = 'onlystory-ru-translation/' + key + '.json';
  const files = unzipSync(zip, { filter: (file) => file.name === name });
  return JSON.parse(strFromU8(files[name]));
}

export async function openRussianPack(
  zip: Uint8Array<ArrayBuffer>,
  release: RussianRelease = spec,
) {
  const digest = await sha256(zip);
  const original =
    zip.byteLength === spec.original.bytes && digest === spec.original.sha256;
  if (
    !original &&
    (zip.byteLength !== release.bytes || digest !== release.sha256)
  )
    throw Error('Unexpected BA translation ZIP');
  if (
    !original &&
    read<{ version: string }>(zip, 'manifest').version !== release.version
  )
    throw Error('BA translation manifest version mismatch');
  const index = read<Index>(zip, 'ru/index');
  const groups = new Set(index.groups.map(String));
  const version = original ? 'original' : release.version;
  return {
    version,
    catalog(episode: Episode, collectionId?: string): Episode {
      if (episode.game !== 'ba' || !episode.id.startsWith('ba-jp-'))
        return episode;
      const group = episode.id.slice(6);
      const title = index.titles[episode.id];
      if (!title) return episode;
      const collection = collectionId && index.collections[collectionId];
      return {
        ...episode,
        titleLocales: { ...episode.titleLocales, ru: title },
        ...(collection && {
          collectionLocales: { ...episode.collectionLocales, ru: collection },
        }),
        ...(groups.has(group) &&
          hashes[group] && {
            russianPackVersion: version,
            textLocales: [
              ...new Set([...(episode.textLocales ?? []), 'ru' as const]),
            ],
          }),
      };
    },
    async apply(chapter: Episode, program?: BaProgram) {
      const group = /^ba-jp-(\d+)$/.exec(chapter.id)?.[1];
      if (chapter.game !== 'ba' || !group || !groups.has(group)) return false;
      // A group number and a matching row count alone cannot detect reordered
      // dialogue. Refuse the entire overlay if this chapter changed upstream.
      if (!hashes[group]?.includes(await russianSourceHash(chapter.nodes)))
        return false;
      const { rows } = read<{ rows: Strings }>(zip, 'ru/' + group);
      const text: string[] = [];
      for (const [i, value] of Object.entries(rows)) {
        if (value.startsWith('#timelineNS;')) continue;
        // The contributor's ZIP remains importable. Project releases already
        // contain corrections, including any later edits to these same rows.
        text[Number(i)] = original
          ? correctedRussianRow(group, i, value)
          : value;
      }
      const translated = localizeBaRussian(
        { nodes: structuredClone(chapter.nodes) },
        text,
        (speaker) => index.names[speaker] ?? index.names[aliases[speaker]],
      );
      chapter.nodes = translated.nodes;
      if (program) program.rowLocales = { ...program.rowLocales, ru: text };
      return true;
    },
  };
}
export type RussianPack = Awaited<ReturnType<typeof openRussianPack>>;
