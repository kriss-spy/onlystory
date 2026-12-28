import { actorCueCorrections } from './actor-cues.ts';
import corrections from './source-corrections.json' with { type: 'json' };

export function applyBaSourceCorrections<
  T extends {
    GroupId: number;
    content: {
      ScriptKr: string;
      TextJp?: string;
      TextEn?: string;
      SelectionGroup?: number;
      Sound?: string;
    }[];
  },
>(source: T): T {
  const scoped = corrections.filter(
    (correction) => correction.group === source?.GroupId,
  );
  const repairs = actorCueCorrections(source?.GroupId, source?.content);
  const rows = source?.content;
  // Global's standalone movie retains its Latin-script title only in the
  // title command. Keep the existing localized text if a new release adds it.
  const movieTitle =
    source?.GroupId === 27 &&
    rows?.[0]?.ScriptKr === '#title;Watashitachi no Quest' &&
    rows[0].TextJp === '' &&
    rows[2]?.ScriptKr.startsWith('#video;Scenario/Main/22000_MV_Video;');
  // Kaho's final motion belongs to answer 3, before answer 4 starts.
  const kaho =
    source?.GroupId === 1006505 &&
    rows[55]?.SelectionGroup === 3 &&
    rows[56]?.SelectionGroup === 0 &&
    rows[56].ScriptKr.startsWith('3;카호;17') &&
    rows[57]?.SelectionGroup === 4;
  const trimSound = rows?.some(
    (r) => typeof r?.Sound === 'string' && r.Sound !== r.Sound.trim(),
  );
  if (!scoped.length && !repairs.length && !kaho && !trimSound && !movieTitle)
    return source;
  const copy = structuredClone(source);
  if (movieTitle)
    copy.content[0].TextJp = rows[0].ScriptKr.slice('#title;'.length);
  if (kaho) copy.content[56].SelectionGroup = 3;
  if (trimSound)
    for (const row of copy.content)
      if (typeof row.Sound === 'string') row.Sound = row.Sound.trim();
  for (const { row, from, to } of repairs) {
    const target = copy.content[row];
    // Keep a command-only row so source indexes and translation alignment survive.
    if (to === '') {
      target.TextJp = '';
      if ('TextEn' in target) target.TextEn = '';
    }
    target.ScriptKr = target.ScriptKr.split('\n')
      .map((line) => (line === from ? to : line))
      .join('\n');
  }
  for (const correction of scoped) {
    const row = copy.content[correction.row];
    if (!row)
      throw new Error(
        `BA correction row missing: ${correction.group}:${correction.row}`,
      );
    if (row.ScriptKr.includes(correction.from))
      row.ScriptKr = row.ScriptKr.replace(correction.from, correction.to);
    // Newer scripts can replace the faulty cue with a different valid
    // expression. Never overwrite that expression with its old value.
    else if (
      !row.ScriptKr.includes(correction.to) &&
      !(
        correction.accepted &&
        row.ScriptKr.split('\n').includes(correction.accepted)
      )
    )
      throw new Error(
        `BA correction source changed: ${correction.group}:${correction.row}`,
      );
  }
  return copy;
}
export function baSourceCorrections(group: number) {
  // Alternate valid cues are a matching rule, not part of the published
  // correction record embedded in existing scene files.
  return corrections
    .filter((correction) => correction.group === group)
    .map(({ accepted: _accepted, ...record }) => record);
}
