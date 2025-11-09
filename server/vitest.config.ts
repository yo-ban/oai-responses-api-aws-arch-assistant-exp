// server/vitest.config.ts
// Configures Vitest for the OpenAI arch assistant server so unit tests share compiler settings.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.test.ts'],
    pool: 'threads'
  }
});
