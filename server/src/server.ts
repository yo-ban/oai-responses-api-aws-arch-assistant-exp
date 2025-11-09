// server/src/server.ts
// Boots the Fastify HTTP server, wires core routes, and exposes a builder for tests.
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { loadConfig, AppConfig } from './config.js';
import { createOpenAIClient } from './openaiClient.js';
import { registerSessionRoutes } from './routes/session.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerExportRoutes } from './routes/export.js';
import { registerHealthRoute } from './routes/health.js';

/**
 * Constructs a Fastify instance with shared middleware, routes, and an OpenAI client.
 *
 * @param config - Application configuration; defaults to values sourced from environment variables.
 * @returns Fastify app instance plus the hydrated OpenAI client and resolved config.
 */
export const buildServer = (config: AppConfig = loadConfig()) => {
  const app = Fastify({
    logger: {
      level: config.logger.level,
      file: config.logger.file
    }
  });
  const client = createOpenAIClient(config);

  app.register(cors, { origin: true });
  app.register(multipart, {
    limits: {
      fileSize: 5 * 1024 * 1024
    }
  });
  registerHealthRoute(app);
  registerSessionRoutes(app, config);
  registerChatRoutes(app, config, client);
  registerExportRoutes(app, config);

  return { app, client, config };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const { app, config } = buildServer();
  app
    .listen({ port: config.port, host: '0.0.0.0' })
    .then(() => {
      app.log.info(`Server ready on port ${config.port}`);
    })
    .catch((error) => {
      app.log.error(error, 'Server failed to start');
      process.exit(1);
    });
}
