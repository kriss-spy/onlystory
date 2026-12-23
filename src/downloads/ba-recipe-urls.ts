// Keep production asset hashing and a single lazy URL table without emitting
// a separate Vite chunk per chapter that bloats the offline precache list.
export default import.meta.glob('./ba/recipes/*.json.gz', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
