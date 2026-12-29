import { it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalBaScript } from '../src/playback/ba/script';
import {
  discoverBaStoriesFromDatabase,
  planBaChapterAssets,
} from '../src/downloads/ba-live';
import { decodeBaChapter } from '../src/playback/ba/text';
import cnSnapshot from '../desktop/cn-snapshot.json' with { type: 'json' };
import {
  attachJapanChinese,
  readChineseDatabase,
} from '../src/downloads/ba/live-chinese';
import { localizeBaChinese } from './ba-localization.mjs';
import { compileStory } from './ba-story.mjs';
import { compileBaSceneSteps } from './ba-scenes.mjs';

const databases = {
  jp: 'ee07f818e61987eaa0f930d3a7bc802f2b622409d5c794cd335d4bd65977ef05',
  gl: '0ba93f542493a9ca8b9f98a4b13f4a912740b337940a264b43430b7046811391',
};
for (const [region, hash] of Object.entries(databases)) {
  it(
    'compiles every discovered BA story and validates its graph and scene steps (' +
      region +
      ')',
    async () => {
      const key = 'BA_' + region.toUpperCase() + '_DATABASE';
      const path = process.env[key] || '.cache/ba-sync/dynamic/' + hash;
      const bytes = readFileSync(path);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (!process.env[key])
        expect(sha256).toBe(
          region === 'jp'
            ? '1b8164dc433b73243d2b55dc1909a86f41b94f4efd0607816c08f74e1ea73d10'
            : hash,
        );
      const { episodes, recipes, totalGroupsInDb, skippedEmptyGroups } =
        await discoverBaStoriesFromDatabase(bytes, {
          region,
          existingIds: new Set(),
        });
      if (region === 'gl' && !process.env[key]) {
        const tables = recipes['ba-gl-10000010'].cachedTables;
        expect(tables.backgrounds).toContainEqual(
          expect.objectContaining({
            Name: 1592269897,
            BGFileName:
              'UIs/03_Scenario/01_Background/BG_HyakkiyakoFestivalRoad',
          }),
        );
        expect(tables.bgm).toContainEqual(
          expect.objectContaining({ Id: 1, Path: 'Audio/BGM/Theme_01' }),
        );
        expect(tables.transitions).toContainEqual(
          expect.objectContaining({
            Name: 1408872282,
            TransitionOut: 'fade',
            TransitionOutDuration: 250,
          }),
        );
      }
      const report = {
        region,
        sha256,
        totalGroupsInDb,
        discovered: episodes.length,
        checked: 0,
        chapters: [],
        events: 0,
        nonNarrative: skippedEmptyGroups,
        merged: [],
        diagnostics: {},
        failures: [],
      };
      const cnFile =
        process.env.BA_CN_DATABASE ||
        '.cache/ba-sync/dynamic/' + cnSnapshot.sha256;
      if (
        region === 'jp' &&
        (process.env.BA_CN_DATABASE || existsSync(cnFile))
      ) {
        const cn = await readChineseDatabase({
          readCatalogAsset: async () => readFileSync(cnFile),
        });
        await attachJapanChinese(episodes, recipes, cn);
        report.chinese = {
          version: cnSnapshot.version,
          rawGroups: cn.groups.size,
          missing: 0,
          withheld: 0,
          matched: 0,
          passages: 0,
          choices: 0,
        };
        for (const ep of episodes) {
          const recipe = recipes[ep.id];
          const continuation = ep.content.continuation;
          if (recipe.cachedSource.chinese) report.chinese.matched++;
          else if (
            !cn.groups.has(recipe.group) ||
            (continuation && !cn.groups.has(continuation.group))
          )
            report.chinese.missing++;
          else report.chinese.withheld++;
        }
        console.log(
          'Mainland Simplified Chinese',
          report.chinese.matched,
          'of',
          episodes.length,
        );
        expect(report.chinese.matched).toBeGreaterThan(0);
      }
      for (const episode of episodes) {
        const recipe = recipes[episode.id],
          source = recipe.cachedSource;
        if (episode.category === 'Event') report.events++;
        if (episode.content.continuation)
          report.merged.push(
            'ba-' + region + '-' + episode.content.continuation.group,
          );
        try {
          const chapter = compileStory(source, recipe.cachedCharacters, {
            tolerant: true,
          });
          chapter.id = episode.id;
          if (source.chinese) {
            const graph = () =>
              chapter.nodes.map((node) => [
                node.id,
                node.next,
                node.choices?.map((choice) => [choice.id, choice.next]),
              ]);
            const before = graph();
            localizeBaChinese(chapter, source, source.chinese);
            expect(graph()).toEqual(before);
            for (const node of chapter.nodes) {
              if (!node.source) continue;
              if (node.kind === 'choice') {
                if (
                  node.choices.some((choice) => !choice.label['zh-CN']?.trim())
                )
                  throw Error('Empty Chinese choice ' + node.id);
                report.chinese.choices++;
              } else if (node.text['zh-CN']) report.chinese.passages++;
              else if (node.kind === 'text' && node.text.ja?.trim())
                throw Error('Empty Chinese passage ' + node.id);
            }
          }
          const steps = compileBaSceneSteps(source, chapter);
          if (
            steps.length !== chapter.nodes.length ||
            steps.some((s, i) => s.id !== chapter.nodes[i].id)
          )
            throw Error('Scene alignment');
          for (const d of chapter.diagnostics ?? [])
            report.diagnostics[d.code] = (report.diagnostics[d.code] ?? 0) + 1;
          // Exercise real video cues and database paths without fetching media.
          const movies = chapter.nodes.filter((n) => n.kind === 'video');
          if (movies.length) {
            const videos = recipe.cachedTables.videos;
            const ids = movies.map(
              (n) =>
                /^#(?:video|videons2);([^;\n]+)/m.exec(
                  canonicalBaScript(source.content[n.source.row].ScriptKr),
                )[1],
            );
            const mediaCatalog = ids.flatMap((id) => {
              const meta = videos.find((v) => String(v.Id) === id);
              if (!meta && !id.startsWith('Scenario/'))
                throw Error('Missing VideoExcel row ' + id);
              const path = meta?.VideoPath[0] ?? id;
              const sound =
                meta?.SoundPath[0] ?? path.replace('_Video', '_Sound');
              return [path + '.mp4', sound + '.ogg'].map((path) => ({
                path,
                name: path.split('/').at(-1),
                url: 'local://' + path,
                assetType: 'media',
              }));
            });
            const plan = planBaChapterAssets({
              group: recipe.group,
              region,
              rows: source.content,
              characters: [],
              tables: { videos },
              mediaCatalog,
              bundleCatalog: [],
            });
            movies.forEach((node, i) => {
              node.video = plan.assets.videos[ids[i]];
              if (
                plan.outputs.find((o) => o.url === node.video)?.soundInput ==
                null
              )
                throw Error('Missing video pair ' + ids[i]);
            });
          }
          decodeBaChapter(chapter, episode);
          report.chapters.push({
            id: episode.id,
            ...(report.chinese && { chinese: !!source.chinese }),
            nodes: chapter.nodes.length,
            diagnostics: chapter.diagnostics?.map(({ code, row }) => ({
              code,
              row,
            })),
          });
          report.checked++;
        } catch (error) {
          report.failures.push({ id: episode.id, error: error.message });
        }
      }
      mkdirSync('.cache/ba-audit', { recursive: true });
      writeFileSync(
        '.cache/ba-audit/' + region + '-compilation.json',
        JSON.stringify(report, null, 2),
      );
      console.log(
        region,
        sha256,
        report.checked,
        'chapters checked,',
        report.nonNarrative.length,
        'unclassified scripts without passages,',
        report.failures.length,
        'failures. No media downloads.',
      );
      expect(report.events).toBeGreaterThan(0);
      expect(report.failures).toEqual([]);
      expect(report.checked).toBe(episodes.length);
      const covered = [
        ...episodes.map((e) => e.id),
        ...report.merged,
        ...report.nonNarrative,
      ];
      expect(covered.length).toBe(totalGroupsInDb);
      expect(new Set(covered).size).toBe(totalGroupsInDb);
      expect(report.merged).toContain('ba-' + region + '-10000045');
      for (const e of episodes.filter((e) => e.category === 'Event'))
        expect(e.title).not.toMatch(/^Episode [0-9]+$/);
      expect(new Set(episodes.map((e) => e.id)).size).toBe(episodes.length);
    },
  );
}
