// Keep production asset hashing and a single URL table without importing
// a separate Vite module per chapter during development.
export default import.meta.glob('./pjsk-recipes/*.json.gz', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
