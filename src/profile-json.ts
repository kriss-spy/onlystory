import type { AppData, ReadingSave } from './model';

// Reader updates replace immutable snapshots. Import and cross-tab sync also
// create new objects, even when the episode ID and timestamp stay the same.
const encodedSaves = new WeakMap<ReadingSave, string>();

export function serializeProfile(data: AppData): string {
  // Join once so we don't also allocate a complete copy of the saves object.
  const parts: string[] = ['{'];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (parts.length > 1) parts.push(',');
    parts.push(JSON.stringify(key), ':');
    if (key !== 'saves') {
      parts.push(JSON.stringify(value));
      continue;
    }
    parts.push('{');
    let first = true;
    for (const [id, save] of Object.entries(data.saves)) {
      if (!first) parts.push(',');
      first = false;
      let json = encodedSaves.get(save);
      if (json === undefined) {
        json = JSON.stringify(save);
        encodedSaves.set(save, json);
      }
      parts.push(JSON.stringify(id), ':', json);
    }
    parts.push('}');
  }
  parts.push('}');
  return parts.join('');
}
