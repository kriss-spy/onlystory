import type { AppData } from './model';

// Chrome serializes individual histories faster than a multi-megabyte profile.
// Join once and keep no JSON between writes. Preserve property order and let
// JSON.stringify handle all names and values, including future profile fields.
export function serializeProfile(data: AppData): string {
  const parts: string[] = [];
  function appendObject(record: object) {
    parts.push('{');
    let first = true;
    for (const [key, value] of Object.entries(record)) {
      if (value === undefined) continue;
      if (!first) parts.push(',');
      first = false;
      parts.push(JSON.stringify(key), ':');
      if (record === data && key === 'saves') appendObject(data.saves);
      else parts.push(JSON.stringify(value));
    }
    parts.push('}');
  }
  appendObject(data);
  return parts.join('');
}
