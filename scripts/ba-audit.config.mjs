import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['scripts/ba-audit.test.mjs'], testTimeout: 300_000 },
});
