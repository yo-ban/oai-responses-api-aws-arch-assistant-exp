// server/src/routes/health.ts
// Exposes a lightweight health endpoint so deploy targets can probe the API without mutating state.
import { FastifyInstance } from 'fastify';

/**
 * Registers a simple JSON health probe that does not touch shared session state.
 *
 * @param app - Fastify instance to decorate with the route.
 */
export const registerHealthRoute = (app: FastifyInstance) => {
  app.get('/health', async (_request, reply) => reply.send({ status: 'ok' }));
};
