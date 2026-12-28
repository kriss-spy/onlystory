import {
  fadeOne,
  restoreLiveFade,
} from '../src/playback/ba/live-transitions.ts';
import { actorCueCorrections } from '../src/playback/ba/actor-cues.ts';
import emotionNames from '../src/playback/ba/emotions.json' with { type: 'json' };
import emotionGaps from '../src/playback/ba/emotion-gaps.json' with { type: 'json' };
import expressionGaps from '../src/playback/ba/expression-gaps.json' with { type: 'json' };
import {
  previousBaBankFace,
  resolveBaExpression,
} from '../src/playback/ba/expressions.ts';
import {
  matchingBaSourceGap,
  validateBaSourceGaps,
} from '../src/playback/ba/source-gaps.ts';
import {
  applyBaSourceCorrections,
  baSourceCorrections,
} from '../src/playback/ba/source-corrections.ts';
import { scriptNameHash } from './ba-script-name.mjs';
import { supportsBackgroundEffect } from '../src/playback/ba/script-effects.ts';
import { baTimeline, cutsceneUrl } from '../src/playback/ba/cutscene.ts';
import { canonicalBaScriptLine } from '../src/playback/ba/script.ts';
import {
  emotionComposition,
  isDotEmotion,
} from '../src/playback/ba/emotion-composition.ts';

// The two adjacent values in 62100 are the Japanese preview and episode
// title from 62105:160 and 62110:0. They are not effect names.
function misplacedEffectTitles(group, rows) {
  const titles = ['次回;弟子たち', '第11話;弟子たち'];
  if (
    group !== 62100 ||
    rows[0]?.ScriptKr !== '#title;10화;둥지' ||
    !titles.every(
      (title, index) => rows[index]?.BGEffect === scriptNameHash(title),
    )
  )
    return [];
  return titles.map((title, row) => ({
    group,
    row,
    field: 'BGEffect',
    from: rows[row].BGEffect,
    to: 0,
    evidence: `Matches TextJp “${title}” at ${row ? '62110:0' : '62105:160'}.`,
  }));
}

// These client recordings show the preceding face staying on screen.
// An empty expression field retains that pose, including during replay.
const verifiedFaceHolds = new Map([
  // group, row, branch, placement, previous face, missing face, model
  [10000090, [54, 0, '4;이즈나 무소속', '01', '61', 'izuna_spr']], // CzgH_3jcQk0 2:02
  [1300805, [5, 0, '3;세리카', '08', '21', 'serika_spr']], // _jqpdffi3fM 0:15
  [1601002, [30, 4, '4;히비키', '02', '21', 'hibiki_spr']], // 5bYGptRnXRw 1:05
  [80000119, [48, 0, '3;시로코 테러', '02', '91', 'CH0263_spr']], // DVYylqPDGvY 1:09
]);

function verifiedFaceHold(source, characters) {
  const cue = verifiedFaceHolds.get(source.GroupId);
  if (!cue) return;
  const [row, branch, placement, previous, missing, model] = cue;
  const before = source.content[row - 1];
  const current = source.content[row];
  const actor = characters?.[placement.split(';')[1]];
  const from = placement + ';' + missing + ';';
  if (
    before?.SelectionGroup === branch &&
    current?.SelectionGroup === branch &&
    before.ScriptKr.startsWith(placement + ';' + previous + ';') &&
    current.ScriptKr.startsWith(from) &&
    actor?.model === model &&
    actor.expressionNames?.includes(previous) &&
    resolveBaExpression(missing, actor.expressionNames, model).mode === 'hold'
  )
    return {
      group: source.GroupId,
      row,
      from,
      to: placement + ';;',
      evidence: 'The client retains the preceding expression ' + previous + '.',
    };
}

export function compileBaScenes(source, chapter, assets, options = {}) {
  const tolerant = options?.tolerant === true;
  const diagnostics = [];
  const recordDiagnostic = (code, row, detail) => {
    diagnostics.push(
      row === undefined ? { code, detail } : { code, row, detail },
    );
  };
  // Pinned releases record the two title cells as declared source gaps.
  // Keep their stored scene rows reproducible when verifying those manifests.
  const titles = tolerant
    ? misplacedEffectTitles(source.GroupId, source.content)
    : [];
  const sourceCorrections = [
    ...titles,
    ...baSourceCorrections(source.GroupId),
    ...actorCueCorrections(source.GroupId, source.content),
  ];
  source = applyBaSourceCorrections(source);
  const hold = verifiedFaceHold(source, assets.characters);
  if (hold) {
    sourceCorrections.push(hold);
    const content = source.content.slice();
    const row = content[hold.row];
    content[hold.row] = {
      ...row,
      ScriptKr: row.ScriptKr.replace(hold.from, hold.to),
    };
    source = { ...source, content };
  }
  if (titles.length) {
    const content = source.content.slice();
    for (const { row, to } of titles)
      content[row] = { ...content[row], BGEffect: to };
    source = { ...source, content };
  }
  if (tolerant && source.GroupId === 11080)
    source = {
      ...source,
      content: restoreLiveFade(
        source.GroupId,
        source.content,
        assets.transitions?.[fadeOne],
      ),
    };
  if (assets.version !== 1 || (assets.region !== 'JP' && !tolerant))
    throw new Error('Invalid JP asset manifest.');
  // BlurRT renders the previous backdrop through a filter, without a media file.
  if (assets.blurBackgrounds?.length) {
    const blur = new Set(assets.blurBackgrounds);
    source = {
      ...source,
      content: source.content.map((row) =>
        blur.has(row.BGName)
          ? { ...row, BGName: 0, blurBackground: true }
          : row,
      ),
    };
  }
  const characters = assets.characters ?? {};
  const warnings = [];
  if (!tolerant) validateBaSourceGaps(source, assets.sourceGaps);
  for (const [index, row] of source.content.entries()) {
    for (const gap of assets.sourceGaps ?? [])
      if (gap.row === index) warnings.push({ ...gap, type: 'source-gap' });
    for (const [key, collection] of [
      ['BGName', assets.backgrounds ?? {}],
      ['Sound', assets.sounds ?? {}],
      ['VoiceJp', assets.voices ?? {}],
    ]) {
      if (
        row[key] &&
        !collection[row[key]] &&
        !matchingBaSourceGap(
          assets.sourceGaps,
          source.GroupId,
          index,
          key,
          row[key],
        )
      ) {
        if (tolerant) {
          recordDiagnostic(
            `missing-${key.toLowerCase()}`,
            index,
            `Missing BA ${key}: ${row[key]}`,
          );
        } else {
          throw new Error(`Missing BA ${key} at row ${index}: ${row[key]}`);
        }
      }
    }
    if (
      row.BGMId &&
      row.BGMId !== 999 &&
      !assets.music?.[row.BGMId] &&
      !matchingBaSourceGap(
        assets.sourceGaps,
        source.GroupId,
        index,
        'BGMId',
        row.BGMId,
      )
    ) {
      if (tolerant) {
        recordDiagnostic(
          'missing-bgm',
          index,
          `Missing BA music: ${row.BGMId}`,
        );
      } else {
        throw new Error(`Missing BA music at ${index}`);
      }
    }
    if (row.Transition && !assets.transitions?.[row.Transition]) {
      if (tolerant) {
        recordDiagnostic(
          'missing-transition',
          index,
          `Missing BA transition: ${row.Transition}`,
        );
      } else {
        throw new Error(`Missing BA transition at ${index}`);
      }
    }
    if (row.Transition && assets.transitions?.[row.Transition]) {
      const transition = assets.transitions[row.Transition];
      for (const key of ['TransitionIn', 'TransitionOut'])
        if (
          !['', 'fade', 'fade_white', 'bgoverlap'].includes(transition[key]) &&
          !(
            ['1', '2', '7', '8', '9'].includes(transition[key]) &&
            /^Effect\/UI\/BGFX\/UI_FX_HorSwipe_(?:LtoR|RtoL|M)_(?:In|Out)$/.test(
              transition[key + 'Resource'] ?? '',
            )
          )
        ) {
          if (tolerant) {
            recordDiagnostic(
              'unsupported-transition',
              index,
              `Unsupported BA ${key}: ${transition[key]}`,
            );
          } else {
            throw new Error(
              `Unsupported BA ${key} at ${index}: ${transition[key]}`,
            );
          }
        }
    }
    if (row.PopupFileName && !assets.popups?.[row.PopupFileName]) {
      if (tolerant) {
        recordDiagnostic(
          'missing-popup',
          index,
          `Missing BA popup image: ${row.PopupFileName}`,
        );
      } else {
        throw new Error(
          `Missing BA popup image at ${index}: ${row.PopupFileName}`,
        );
      }
    }
    if (
      row.BGEffect &&
      !supportsBackgroundEffect(source.GroupId, index, row) &&
      !matchingBaSourceGap(
        assets.sourceGaps,
        source.GroupId,
        index,
        'BGEffect',
        row.BGEffect,
      )
    ) {
      if (tolerant) {
        recordDiagnostic(
          'unsupported-bg-effect',
          index,
          `Unsupported BA background effect: ${row.BGEffect}`,
        );
      } else {
        throw new Error(
          `Unsupported BA background effect at ${index}: ${row.BGEffect}`,
        );
      }
    }
    if (row.BGEffect === 3134544579)
      for (const name of [
        'FX_TEX_Smoke_17',
        'BA_UnderFire_Fire1',
        'BA_UnderFire_Fire2',
        'BA_UnderFire_Fire3',
        'BA_UnderFire_HardRain',
      ])
        if (!assets.effects?.[name]) {
          if (options.missingReferenceArt) {
            recordDiagnostic(
              'missing-effect-texture',
              index,
              'Gunfire and smoke visuals are unavailable.',
            );
            break;
          }
          if (tolerant) {
            recordDiagnostic(
              'missing-effect-texture',
              index,
              `Missing UnderFire texture: ${name}`,
            );
          } else {
            throw new Error(`Missing UnderFire texture at ${index}: ${name}`);
          }
        }
    if (row.BGEffect === 3134544579 && !assets.sounds?.UI_FX_BG_UnderFire) {
      if (tolerant) {
        recordDiagnostic(
          'missing-effect-sound',
          index,
          'Missing UnderFire sound: UI_FX_BG_UnderFire',
        );
      } else {
        throw new Error(`Missing UnderFire sound at ${index}`);
      }
    }
    const video = /(?:^|\n)#(?:video|videons2);([^\n;]+)/i.exec(
      row.ScriptKr,
    )?.[1];
    if (video && !assets.videos?.[video]) {
      if (tolerant) {
        recordDiagnostic('missing-video', index, `Missing BA video: ${video}`);
      } else {
        throw new Error(`Missing BA video at ${index}: ${video}`);
      }
    }
    const cutscene = baTimeline(row.ScriptKr);
    if (cutscene) {
      const declared = assets.cutscenes?.[cutscene];
      if (declared?.supported === true) {
        if (
          !declared.url ||
          declared.url !== cutsceneUrl(chapter.id, cutscene) ||
          !assets.files?.some((file) => file.url === declared.url)
        )
          throw Error(`Invalid BA cutscene render at ${index}: ${cutscene}`);
        if (cutscene === 'ScCutScene/ScCutScene_90002000_02')
          recordDiagnostic(
            'noninteractive-cutscene',
            index,
            'The cutscene recording does not support the original touch and slide interactions.',
          );
      } else if (
        !declared ||
        declared.supported !== false ||
        !declared.reason?.trim()
      ) {
        if (tolerant) {
          // Use the same localized notice for preflight and playback.
          // The warning retains the exact Unity path and source row.
          const reason =
            'Original Unity 3D cutscene is not supported by this reader.';
          recordDiagnostic('unsupported-cutscene', index, reason);
          // Supply the same explicit capability declaration the renderer
          // expects after the reader accepts the preflight warning.
          assets = {
            ...assets,
            cutscenes: {
              ...assets.cutscenes,
              [cutscene]: { supported: false, reason },
            },
          };
          warnings.push({
            type: 'unsupported-cutscene',
            row: index,
            path: cutscene,
            reason,
          });
        } else {
          throw new Error(
            `Missing BA cutscene capability declaration at ${index}: ${cutscene}`,
          );
        }
      } else {
        warnings.push({
          type: 'unsupported-cutscene',
          row: index,
          path: cutscene,
          reason: declared.reason,
        });
      }
    }
    for (const line of row.ScriptKr.split('\n').map(canonicalBaScriptLine)) {
      if (/^[1-5];/.test(line)) {
        const actor = line.split(';')[1];
        if (
          !characters[actor] &&
          !matchingBaSourceGap(
            assets.sourceGaps,
            source.GroupId,
            index,
            'Character',
            actor,
          )
        ) {
          if (tolerant) {
            recordDiagnostic(
              'missing-character',
              index,
              `Missing BA character asset: ${actor}`,
            );
          } else {
            throw new Error(`Missing BA character at ${index}`);
          }
        }
      }
      const [command, action, value] = line.trim().split(';');
      if (
        command === '#fx' &&
        !['Shot_Center', 'AronaTouch', 'PlanaTouch'].includes(action)
      ) {
        if (tolerant) {
          recordDiagnostic(
            'unsupported-scene-effect',
            index,
            `Unsupported BA scene effect: ${action}`,
          );
        } else {
          throw new Error(`Unsupported BA scene effect at ${index}: ${action}`);
        }
      }
      const effectKeys =
        command === '#fx' && action === 'Shot_Center'
          ? ['FX_TEX_Hit_01']
          : /^#[1-5]$/.test(command) && action === 'fx' && value === 'nkultra'
            ? ['FX_TEX_Flare_03', 'FX_TEX_Noise_15']
            : /^#[1-5]$/.test(command) &&
                action === 'fx' &&
                value === 'nkultrabreak'
              ? [
                  'FX_TEX_Lightning_RGB_02a',
                  'FX_TEX_Circle_01',
                  'FX_TEX_Stretch_Scroll_06',
                ]
              : [];
      for (const key of effectKeys)
        if (!assets.effects?.[key]) {
          if (tolerant) {
            recordDiagnostic(
              'missing-effect-texture',
              index,
              `Missing BA effect texture: ${key}`,
            );
          } else {
            throw new Error(
              `Missing BA native effect texture at ${index}: ${key}`,
            );
          }
        }
      if (
        /^[1-5]$/.test(command) &&
        characters[action]?.expressionNames &&
        !characters[action].invisible
      ) {
        const asset = characters[action];
        const resolution = resolveBaExpression(
          value,
          asset.expressionNames,
          asset.model,
          previousBaBankFace(source.content, index, command, action, value),
        );
        if (resolution.mode === 'hold') {
          const isDeclaredGap = expressionGaps.some(
            (gap) =>
              gap.group === source.GroupId &&
              gap.row === index &&
              gap.model === asset.model &&
              gap.face === value,
          );
          if (!isDeclaredGap && !tolerant)
            throw new Error(
              `Unsupported BA expression at ${index}: ${action} ${value}`,
            );
          if (!isDeclaredGap && tolerant) {
            recordDiagnostic(
              'unknown-expression',
              index,
              `Unknown BA expression for ${action}: ${value} (keeping previous expression)`,
            );
          }
          warnings.push({
            row: index,
            character: action,
            model: asset.model,
            expression: value,
            behavior: 'keep-previous-expression',
            reason:
              'The authored expression is absent from the original packaged skeleton. Keep the preceding expression.',
          });
        }
      }
      if (/^#[1-5]$/.test(command)) {
        if (action === 'em' && !isDotEmotion(value)) {
          const sprite = emotionNames[value];
          if (!sprite) {
            const isDeclaredGap = emotionGaps.some(
              (gap) =>
                gap.group === source.GroupId &&
                gap.row === index &&
                gap.value === value,
            );
            if (!isDeclaredGap && !tolerant)
              throw new Error(`Unsupported BA emotion at ${index}: ${value}`);
            if (!isDeclaredGap && tolerant) {
              recordDiagnostic(
                'unknown-emotion',
                index,
                `Unknown BA emotion: ${value} (omitted)`,
              );
            }
            warnings.push({
              row: index,
              character: action,
              expression: value,
              behavior: 'omit-unknown-emotion',
              reason:
                'The authored emoji label has no pinned original sprite mapping. Continue without this emoji.',
            });
          } else
            for (const piece of emotionComposition(sprite).pieces)
              if (!assets.emotions?.[piece.sprite]) {
                if (tolerant) {
                  recordDiagnostic(
                    'missing-emotion-sprite',
                    index,
                    `Missing BA emotion sprite: ${piece.sprite}`,
                  );
                } else {
                  throw new Error(
                    `Missing BA emotion at ${index}: ${piece.sprite}`,
                  );
                }
              }
        }
        if (
          action === 'fx' &&
          !['{shot}', 'nkultra', 'nkultrabreak', 'glitch', '{Kei}'].includes(
            value,
          )
        ) {
          const isDeclaredGap = matchingBaSourceGap(
            assets.sourceGaps,
            source.GroupId,
            index,
            'ActorEffect',
            value,
          );
          if (!isDeclaredGap && !tolerant)
            throw new Error(
              `Unsupported BA actor effect at ${index}: ${value}`,
            );
          if (!isDeclaredGap && tolerant) {
            recordDiagnostic(
              'unsupported-actor-effect',
              index,
              `Unsupported BA actor effect: ${value} (omitted)`,
            );
          }
          warnings.push({
            row: index,
            character: action,
            expression: value,
            behavior: 'omit-unsupported-actor-effect',
            reason:
              'The authored actor effect has no reader implementation. Continue without this effect.',
          });
        }
      }
    }
  }
  const steps = compileBaSceneSteps(source, chapter, { tolerant });
  if (tolerant) {
    // A missing background must not stop the stage before it draws the
    // characters. Leave the current backdrop in place and retain the original
    // cue in the source and diagnostics.
    for (const step of steps)
      for (const row of [...step.rows, ...(step.afterRows ?? [])])
        if (row.BGName && !assets.backgrounds?.[row.BGName]) row.BGName = 0;
  }
  return {
    version: 1,
    id: chapter.id,
    steps,
    ...(chapter.rowLocales ? { rowLocales: chapter.rowLocales } : {}),
    assets,
    ...(sourceCorrections.length ? { sourceCorrections } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

export function compileBaSceneSteps(source, chapter, options = {}) {
  const tolerant = options?.tolerant === true;
  source = applyBaSourceCorrections(source);
  // Command-only timeline and touch cues can have their own nodes. They
  // must not also play when leaving an earlier passage on the same branch.
  const nodeRows = new Set(chapter.nodes.map((node) => node.source?.row));
  let previous = -1;
  const steps = chapter.nodes.map((node) => {
    const row = node.source?.row ?? source.content.length - 1;
    const selection = node.source
      ? (source.content[row]?.SelectionGroup ?? 0)
      : 0;
    const incoming = source.content
      .slice(previous + 1, row + 1)
      .map((data, i) => ({ ...data, row: previous + 1 + i }))
      .filter(
        (data) =>
          (data.SelectionGroup ?? 0) === selection ||
          (data.SelectionGroup ?? 0) === 0,
      );
    previous = row;
    // A branch can finish with command-only cues. These run when leaving its
    // final readable passage, before the common join, only on the chosen path.
    const afterRows = [];
    if (node.source && selection) {
      for (let i = row + 1; i < source.content.length; i++) {
        const data = source.content[i];
        if (data.SelectionGroup !== selection) break;
        if (nodeRows.has(i)) {
          afterRows.length = 0;
          break;
        }
        afterRows.push({ ...data, row: i });
      }
    }
    return {
      id: node.id,
      rows: incoming,
      ...(afterRows.length ? { afterRows } : {}),
    };
  });
  const accounted = steps
    .flatMap((step) => [...step.rows, ...(step.afterRows ?? [])])
    .map((row) => row.row);
  if (
    !tolerant &&
    (accounted.length !== source.content.length ||
      new Set(accounted).size !== accounted.length)
  )
    throw new Error('BA scene/source alignment failed.');
  return steps;
}
