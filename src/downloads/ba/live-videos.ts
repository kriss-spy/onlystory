import { canonicalBaScript } from '../../playback/ba/script';
import type { BaSchema } from '../ba-config';
import type { BaAssetPlan, BaCatalogEntry } from '../ba-live';
import fallback from './video-paths.json';

// Both databases use the same video column. Global inserts VideoTeenPath
// before the separate sound column.
export function videoSchema(schema: BaSchema, global: boolean): BaSchema {
  if (schema.types.VideoExcel) return schema;
  const field = (name: string, index: number, is_vector = true) => ({
    name,
    field: {
      index,
      is_vector,
      cs_type: is_vector ? 'System.String' : 'System.Int32',
    },
    annotation: is_vector ? 'str' : 'int',
  });
  return {
    ...schema,
    types: {
      ...schema.types,
      VideoExcel: {
        fields: [
          field('Id', 0, false),
          field('VideoPath', 2),
          field('SoundPath', global ? 4 : 3),
        ],
      },
    },
  };
}

const legacyPaths: Record<string, string> = fallback;

export function planLiveVideos(
  rows: Record<string, unknown>[],
  tables: Record<string, unknown>[] | undefined,
  region: 'jp' | 'gl',
  prefix: string,
  find: (paths: string[]) => BaCatalogEntry | undefined,
  add: (entry: BaCatalogEntry, role: 'video' | 'video-sound') => number,
  plan: Pick<BaAssetPlan, 'assets' | 'missing' | 'outputs'>,
) {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const [, id] of canonicalBaScript(String(row.ScriptKr ?? '')).matchAll(
      /^#(?:video|videons2);([^;\n]+)/gm,
    )) {
      if (seen.has(id)) continue;
      seen.add(id);
      const meta = tables?.find((t) => String(t.Id) === id);
      const direct = /^Scenario\/(?:Main|Event)\/[a-z0-9_-]+$/i.test(id);
      if (!direct && !/^\d+$/.test(id)) continue;
      const path = direct
        ? id
        : Array.isArray(meta?.VideoPath)
          ? meta.VideoPath[0]
          : (legacyPaths[id] ??
            (/^10\d{3}$/.test(id)
              ? 'Scenario/Event/' + id + '_Title_Video'
              : undefined));
      if (
        typeof path !== 'string' ||
        !/^Scenario\/(?:Main|Event)\/[a-z0-9_-]+$/i.test(path)
      )
        continue;
      const base = path.replace(/_(en|kr|tw|th|gl)$/i, '');
      const video = find(
        (region === 'gl'
          ? [base + '_en', base + '_gl', base, path]
          : [path]
        ).map((p) => p + '.mp4'),
      );
      if (!video) continue;
      const soundPath = Array.isArray(meta?.SoundPath)
        ? meta.SoundPath[0]
        : base.replace(/_Video(?=_\d+$|$)/i, '_Sound');
      const sound =
        typeof soundPath === 'string' && soundPath
          ? find([soundPath + '.ogg'])
          : undefined;
      const local = video.url.startsWith('local://');
      // These scenario movies store their visual stream and soundtrack
      // separately. Only mux an original soundtrack supplied in the folder.
      if (!local && !sound) continue;
      const soundInput =
        local && sound?.url.startsWith('local://')
          ? add(sound, 'video-sound')
          : undefined;
      const input = add(video, 'video');
      const url =
        prefix + '/videos/' + (direct ? id.replaceAll('/', '_') : id) + '.mp4';
      plan.assets.videos[id] = url;
      plan.outputs.push({
        kind: 'video',
        input,
        url,
        ...(local ? {} : { visualOnly: true }),
        ...(soundInput === undefined ? {} : { soundInput }),
      });
      if (soundInput === undefined && soundPath)
        plan.missing.push({
          kind: 'movie-soundtrack',
          reference: soundPath + '.ogg',
        });
    }
  }
}
