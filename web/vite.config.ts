// web/vite.config.ts
// Configures Vite with React and a proxy so the frontend can call the local Fastify backend during development.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3100'
    }
  }
});
