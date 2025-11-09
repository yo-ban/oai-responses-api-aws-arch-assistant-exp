// server/src/routes/session.ts
// Registers session management endpoints to create new editing sessions and expose shared config.
import { FastifyInstance } from 'fastify';
import { sessionStore } from '../services/sessionStore.js';
import { AppConfig, toUiConfig } from '../config.js';

/**
 * Exposes endpoints for creating and retrieving collaborative sessions along with UI configuration.
 *
 * @param app - Fastify instance receiving the routes.
 * @param config - Application config used to derive UI-facing metadata.
 */
export const registerSessionRoutes = (app: FastifyInstance, config: AppConfig) => {
  app.post('/api/session', async (_request, reply) => {
    const session = sessionStore.create();
    return reply.send({
      session,
      config: toUiConfig(config)
    });
  });

  app.get('/api/session/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = sessionStore.get(id);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }
    return reply.send({
      session,
      config: toUiConfig(config)
    });
  });
};
