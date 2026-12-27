// Only completed checks have a verdict. Interrupted entries have no 'cleaned'
// record, and cannot override a previous failure or count as a pass.
export function retryIds(rows) {
  const outcomes = new Map();
  const priority = new Set();
  for (const row of rows) {
    if (
      row.stage === 'offline failed' &&
      !row.error?.includes('opened offline with warnings')
    )
      priority.add(row.id);
    if (row.stage === 'cleaned') outcomes.set(row.id, row.passed);
  }
  const ids = [...outcomes]
    .filter(([, passed]) => passed === false)
    .map(([id]) => id);
  if (!ids.length || ids.some((id) => !/^ba-(jp|gl)-\d+$/.test(id)))
    throw Error('Invalid or empty BA retry list');
  return ids.sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)));
}

export function localMediaBlocked(message) {
  return /No local media match for |External soundtrack disabled/.test(message);
}
