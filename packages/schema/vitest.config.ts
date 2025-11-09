// packages/schema/vitest.config.ts
// Applies a minimal Vitest config for schema validation tests to share runtime defaults.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.test.ts'],
    pool: 'threads'
  }
});
