// Lower localized quiz prompts to ordinary selection groups. Keep original
// row indices so the scene compiler can replay the pivot before each retry.
export function prepareQuestions(rows) {
  const questions = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (
      !/^#Q;/i.test(row?.ScriptKr) ||
      typeof row.TextJp !== 'string' ||
      !row.TextJp.trim()
    )
      continue;
    const [question, ...labels] = row.TextJp.trim().split(/\r?\n/);
    const keys = [...row.ScriptKr.matchAll(/^\[as(\d+)\]/gm)].map((m) =>
      Number(m[1]),
    );
    if (
      !question ||
      keys.length < 2 ||
      labels.length !== keys.length ||
      labels.some((l, j) => !l.startsWith('[as' + keys[j] + ']'))
    )
      continue;
    let pivot = i - 1;
    while (
      pivot >= 0 &&
      !rows[pivot].TextJp &&
      !rows[pivot].SelectionGroup &&
      !/^#jumppivot;/.test(rows[pivot].ScriptKr)
    )
      pivot--;
    const marker = /^#jumppivot;(\d+)$/.exec(rows[pivot]?.ScriptKr);
    if (!marker) continue;
    const retry = new Set(),
      groups = new Set(),
      jumps = [];
    for (
      let j = i + 1;
      j < rows.length && keys.includes(rows[j].SelectionGroup);
      j++
    ) {
      const part = rows[j];
      groups.add(part.SelectionGroup);
      if (
        part.ScriptKr === '#jump;' + marker[1] &&
        rows[j + 1]?.SelectionGroup !== part.SelectionGroup
      ) {
        retry.add(part.SelectionGroup);
        jumps.push(j);
      }
    }
    if (groups.size !== keys.length || !retry.size || retry.size >= keys.length)
      continue;
    questions.set(i, { question, retry });
    for (const j of [pivot, ...jumps]) rows[j] = { ...rows[j], ScriptKr: '' };
    rows[i] = {
      ...row,
      ScriptKr: row.ScriptKr.split('\n')
        .slice(1)
        .join('\n')
        .replace(/^\[as/gm, '[s'),
      TextJp: labels.join('\n').replace(/^\[as/gm, '[s'),
    };
  }
  return questions;
}
