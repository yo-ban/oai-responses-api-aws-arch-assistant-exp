// web/vitest.config.ts
// Configures Vitest so the web package can run lightweight unit tests alongside Vite.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx']
  }
});
