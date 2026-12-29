import { canonicalBaScriptLine } from '../src/playback/ba/script.ts';
import { parseBaText } from '../src/playback/ba/markup.ts';
import { prepareQuestions } from './ba-questions.mjs';
import { scriptNameHash } from './ba-script-name.mjs';
import { applyBaSourceCorrections } from '../src/playback/ba/source-corrections.ts';

// Presentation can change between regions without changing a passage. Keep the
// complete Korean narrative and choice anchors, their source order and branch.
export function baNarrativeAnchor(row) {
  return row.ScriptKr.split('\n')
    .map(canonicalBaScriptLine)
    .filter((line) =>
      /^(?:[1-5];|\[[an]?s\d*\]|#(?:[Qq]|jump|jumppivot|na|st[mr]?|place|title|continued|Ending|nextepisode|timelineNS|touch|video|videons2)(?:;|$))/.test(
        line,
      ),
    )
    .join('\n');
}

function narrativeRole(anchor) {
  return anchor
    .split('\n')
    .map((line) => {
      const [command, actor, ...rest] = line.split(';');
      if (/^[1-5]$/.test(command))
        return [command, actor, rest.length >= 2].join(';');
      if (/^#(?:na|[Qq])$/.test(command))
        return [command, actor, rest.length > 0].join(';');
      if (/^#jump(?:pivot)?$/.test(command)) return line;
      return line.match(/^\[[an]?s\d*\]/)?.[0] ?? command;
    })
    .join('\n');
}

// Some movie rows put the playback command in TextJp instead of dialogue.
function hasDialogue(row) {
  const text = row.TextJp.trim();
  return (
    text !== '' &&
    !(
      /^#(?:video|videons2);/.test(text) &&
      /^\s*#(?:video|videons2);/im.test(row.ScriptKr)
    )
  );
}

function sameNarrative(row, translated) {
  const sameJapanese = row.TextJp === translated.TextJp;
  if (sameJapanese && row.ScriptKr === translated.ScriptKr) return true;
  if (!sameJapanese && hasDialogue(row) !== hasDialogue(translated))
    return false;
  const original = baNarrativeAnchor(row);
  const global = baNarrativeAnchor(translated);
  if (original === global) return Boolean(original) || sameJapanese;
  return (
    sameJapanese &&
    row.TextJp.trim() &&
    narrativeRole(original) === narrativeRole(global)
  );
}

function validRow(row, group) {
  return (
    row?.GroupId === group &&
    typeof row.ScriptKr === 'string' &&
    typeof row.TextJp === 'string' &&
    Number.isSafeInteger(row.SelectionGroup) &&
    row.SelectionGroup >= 0
  );
}

// [ns] and [s] use the same selection IDs. Quiz answers have retry semantics.
function choiceKeys(text) {
  return [...text.matchAll(/^\[([an]?)s(\d*)\]/gm)]
    .map(([, quiz, key]) => (quiz === 'a' ? 'as' : 's') + key)
    .join(',');
}

export function validateBaEnglishAlignment(source, english) {
  if (
    !Number.isSafeInteger(source?.GroupId) ||
    source.GroupId !== english?.GroupId ||
    !Array.isArray(source.content) ||
    !Array.isArray(english.content) ||
    !source.content.length ||
    source.content.length !== english.content.length
  )
    throw Error('BA English source row count or group differs');
  for (const [index, row] of source.content.entries()) {
    const translated = english.content[index];
    if (
      !validRow(row, source.GroupId) ||
      (row !== translated && !validRow(translated, source.GroupId)) ||
      (translated.TextEn !== undefined &&
        typeof translated.TextEn !== 'string') ||
      row.SelectionGroup !== translated.SelectionGroup ||
      (row !== translated && !sameNarrative(row, translated))
    )
      throw Error(
        `BA English narrative/branch identity differs at ${source.GroupId}:${index}`,
      );
    if (hasDialogue(row) && !translated.TextEn?.trim())
      throw Error(`BA English dialogue missing at ${source.GroupId}:${index}`);
    if (
      !row.TextJp.includes('[') &&
      !translated.TextJp.includes('[') &&
      !translated.TextEn?.includes('[') &&
      !/^\[[an]?s\d*\]/m.test(row.ScriptKr)
    )
      continue;
    const expected = choiceKeys(row.ScriptKr);
    if (
      expected !== choiceKeys(row.TextJp) ||
      expected !== choiceKeys(translated.TextEn ?? '') ||
      (row.TextJp !== translated.TextJp &&
        expected !== choiceKeys(translated.TextJp))
    )
      throw Error(
        `BA English choice identities differ at ${source.GroupId}:${index}`,
      );
  }
}

function englishSpeakers(characters) {
  const names = new Map(
    (characters?.DataList ?? []).map((c) => [c.CharacterName, c.NameEN]),
  );
  const koreanNames = new Map(
    (characters?.DataList ?? []).map((c) => [c.NameKR, c.NameEN]),
  );
  const resolved = new Map();
  return (script) => {
    let name;
    for (const line of script.split('\n').map(canonicalBaScriptLine)) {
      const parts = line.split(';');
      if (
        (parts[0] === '#na' && parts.length >= 3) ||
        (/^[1-5]$/.test(parts[0]) && parts.length >= 4)
      )
        name = parts[1];
    }
    if (name === undefined) return undefined;
    if (!resolved.has(name))
      resolved.set(
        name,
        names.get(scriptNameHash(name)) ??
          koreanNames.get(name) ??
          (name.startsWith('통신')
            ? koreanNames.get(name.slice(2))
            : undefined) ??
          '',
      );
    return resolved.get(name);
  };
}

// Quiz prompts include the script's speaker prefix in the Global text.
// Only the script controls retry branches, including out-of-order answer IDs.
function englishQuestion(text, script) {
  if (!/^#Q;/i.test(script)) return '';
  const [prefix, actor] = script.split(';');
  const header = prefix + ';' + actor + ';';
  const first = text.split(/\r?\n/, 1)[0];
  if (
    !first.startsWith(header) ||
    !parseBaText(first.slice(header.length)).text.trim()
  )
    throw Error('BA English quiz prompt missing');
  return first.slice(header.length);
}

// Global stores both languages on the same rows. Check the complete script
// before advertising English without compiling thousands of passage graphs.
export function liveEnglishCheck(characters) {
  const speaker = englishSpeakers(characters);
  return (source) => {
    try {
      const corrected = applyBaSourceCorrections(source);
      validateBaEnglishAlignment(source, source);
      let readable = false;
      let questions;
      for (const [index, row] of corrected.content.entries()) {
        const { ScriptKr, TextEn } = row;
        if (/^#Q;/i.test(ScriptKr)) {
          questions ??= prepareQuestions(corrected.content.slice());
          if (!questions.has(index)) return false;
        } else if (/^\[as\d*\]/m.test(ScriptKr) || /^#Q;/i.test(TextEn))
          return false;
        if (!hasDialogue(row)) continue;
        if (!parseBaText(TextEn).text.trim()) return false;
        const name = speaker(ScriptKr);
        if (name !== undefined && !name.trim()) return false;
        englishQuestion(TextEn, ScriptKr);
        if (!/#timelineNS;/i.test(ScriptKr)) readable = true;
        if (!/^\[[an]?s\d*\]/m.test(ScriptKr)) continue;
        if (/^\[[an]?s\d*\][ \t]*$/m.test(ScriptKr)) return false;
        const keys = new Set();
        for (const [, key, label] of TextEn.matchAll(
          /^\[[an]?s(\d*)\][ \t]*(.*)$/gm,
        )) {
          if (
            !Number.isSafeInteger(Number(key)) ||
            keys.has(Number(key)) ||
            !parseBaText(label).text.trim()
          )
            return false;
          keys.add(Number(key));
        }
      }
      return readable;
    } catch {
      // A malformed or incomplete translation must not prevent JP discovery.
      return false;
    }
  };
}

// Preserve the JP script and passage graph. Check both regional scripts with
// the Global name table before keeping only the corresponding English rows.
export function liveEnglishOverlayCheck(characters) {
  const check = liveEnglishCheck(characters);
  return (jpSource, globalSource) => {
    try {
      validateBaEnglishAlignment(jpSource, globalSource);
      if (!check(globalSource)) return;
      const text = globalSource.content.map((row) => row.TextEn ?? '');
      const content = jpSource.content.map((row, i) => ({
        ...row,
        TextEn: text[i],
      }));
      if (check({ GroupId: jpSource.GroupId, content })) return text;
    } catch {
      // A regional mismatch leaves the entire JP chapter in Japanese.
    }
  };
}

export function localizeBaChapter(chapter, source, english, characters) {
  validateBaEnglishAlignment(source, english);
  const corrected = applyBaSourceCorrections(english);
  const speaker = englishSpeakers(characters);
  return applyTranslation(
    chapter,
    corrected,
    'en',
    corrected.content.map((row) => row.TextEn ?? ''),
    (index) => speaker(corrected.content[index].ScriptKr),
  );
}

// Mainland scripts put localized dialogue inside the commands themselves.
// Match the entire ordered sequence of speakers, narrative roles and choices.
// Never copy a CN command or an actor into the Japanese playback program.
function chineseRow(row) {
  const roles = [];
  const parts = [];
  let speaker;
  for (const line of baNarrativeAnchor(row).split('\n')) {
    if (!line) continue;
    const [command, ...args] = line.split(';');
    if (/^[1-5]$/.test(command)) {
      roles.push([command, args[0], args.length >= 3]);
      if (args.length < 3) continue;
      speaker = args[0];
      parts.push(args.slice(2).join(';'));
    } else if (command === '#na') {
      if (args.length > 1) speaker = args[0];
      roles.push([command, speaker, args.length]);
      parts.push(args.at(-1));
    } else if (/^#st[mr]?$/.test(command)) {
      roles.push(command);
      parts.push(args.slice(3).join(';'));
    } else if (
      /^#(?:title|place|Ending|nextepisode|continued)$/.test(command)
    ) {
      roles.push(command);
      // The standalone continuation card has no dialogue payload.
      // Use the mainland UI label (Localize key 1344287724).
      parts.push(
        command === '#continued' && !args.length ? '待续...' : args.join(';'),
      );
    } else if (/^\[n?s\d*\]/.test(line)) {
      roles.push(choiceKeys(line));
      parts.push(line);
    } else if (/^#(?:video|videons2|touch|timelineNS)$/.test(command)) {
      roles.push(line);
    } else throw Error('Unsupported CN branch');
  }
  if (parts.length > 1 && !parts.every((p) => /^\[n?s\d*\]/.test(p)))
    throw Error('Ambiguous CN dialogue');
  return { role: JSON.stringify(roles), text: parts.join('\n'), speaker };
}

const untranslated =
  /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export function matchBaChinese(source, rows, names) {
  if (!rows?.length || rows.length !== source.content.length) return;
  const text = [],
    speakers = [];
  let readable = false;
  try {
    const corrected = applyBaSourceCorrections(source);
    for (const [i, jp] of source.content.entries()) {
      const cn = rows[i];
      if (
        !validRow(jp, source.GroupId) ||
        cn.GroupId !== source.GroupId ||
        cn.SelectionGroup !== jp.SelectionGroup
      )
        return;
      const translated = chineseRow(cn);
      if (chineseRow(jp).role !== translated.role) return;
      const value = translated.text;
      const plain = parseBaText(value).text.trim();
      const original = corrected.content[i];
      const dialogue =
        hasDialogue(original) && !/#timelineNS;/i.test(original.ScriptKr);
      if (untranslated.test(plain) || (dialogue && !plain)) return;
      const choices = choiceKeys(jp.ScriptKr);
      if (choices !== choiceKeys(jp.TextJp) || choices !== choiceKeys(value))
        return;
      if (choices) {
        const keys = new Set();
        for (const [, key, label] of value.matchAll(/^\[n?s(\d*)\](.*)$/gm)) {
          if (
            !Number.isSafeInteger(+key) ||
            keys.has(+key) ||
            !parseBaText(label).text.trim()
          )
            return;
          keys.add(+key);
        }
      }
      const name = translated.speaker;
      let label = '';
      if (name !== undefined) {
        label = names.get(scriptNameHash(name));
        if (!label?.trim() || untranslated.test(label)) return;
      }
      readable ||= dialogue;
      text.push(original.ScriptKr ? value : '');
      speakers.push(label);
    }
    if (readable) return { text, speakers };
  } catch {
    // Unexpected script syntax withholds only this chapter.
  }
}

export function localizeBaChinese(chapter, source, overlay) {
  if (
    overlay.text.length !== source.content.length ||
    overlay.speakers.length !== source.content.length
  )
    throw Error('BA Chinese source row count differs');
  return applyTranslation(
    chapter,
    source,
    'zh-CN',
    overlay.text,
    (index) => overlay.speakers[index],
  );
}

// The optional Russian pack is keyed by compiled JP source row. Its
// complete chapter fingerprint is checked before reaching this point.
export function localizeBaRussian(chapter, rows, name) {
  return applyTranslation(chapter, undefined, 'ru', rows, (_, node) =>
    name(node.speaker),
  );
}

function applyTranslation(chapter, source, locale, rows, speaker) {
  for (const node of chapter.nodes) {
    if (!node.source) continue;
    const translated = source?.content[node.source.row];
    const text = rows[node.source.row] ?? '';
    if (
      locale === 'ru' &&
      node.kind === 'text' &&
      node.text.ja.trim() &&
      !text.trim()
    )
      throw Error(`BA Russian dialogue missing at ${node.id}`);
    const question =
      locale === 'en' && englishQuestion(text, translated.ScriptKr);
    const parsed = parseBaText(question || text);
    node.text[locale] =
      (node.kind === 'choice' && !question) ||
      /#timelineNS;/i.test(translated?.ScriptKr ?? '')
        ? ''
        : parsed.text;
    if (node.choices) {
      const labels = [...text.matchAll(/^\[[an]?s(\d*)\]\s*(.+)$/gm)];
      for (const choice of node.choices) {
        const label = labels.find((m) => `s${Number(m[1])}` === choice.id);
        if (!label)
          throw Error(`BA ${locale} choice missing: ${node.id}/${choice.id}`);
        choice.label[locale] = parseBaText(label[2]).text;
      }
    }
    if (node.speaker) {
      const name = speaker(node.source.row, node);
      if (!name?.trim())
        throw Error(`BA ${locale} speaker missing at ${node.id}`);
      node.speakerLocales = {
        ja: node.speaker,
        en: '',
        'zh-CN': node.speaker,
        ...node.speakerLocales,
        [locale]: name,
      };
    }
    node.scene.textPausesLocales = {
      ja: node.scene.textPauses ?? [],
      ...node.scene.textPausesLocales,
      [locale]: parsed.pauses,
    };
    if (node.playerName)
      node.playerName.fallbackLocales = {
        ja: 'プレイヤー',
        en: 'Sensei',
        'zh-CN': 'プレイヤー',
        ...node.playerName.fallbackLocales,
        [locale]:
          locale === 'en' ? 'Sensei' : locale === 'ru' ? 'Сенсей' : '玩家',
      };
  }
  // Command-only caption and location rows also need a real translation.
  chapter.rowLocales = { ...chapter.rowLocales, [locale]: rows };
  return chapter;
}
