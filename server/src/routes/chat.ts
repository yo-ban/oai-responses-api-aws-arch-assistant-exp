// server/src/routes/chat.ts
// Handles chat interactions by validating payloads, invoking the agent, and persisting session updates.
import { FastifyInstance } from 'fastify';
import {
  chatRequestSchema,
  type TraceEntry,
  type Diagram,
  type CloudFormationTemplateFile,
  type Plan
} from '@openarch/schema';
import { AppConfig } from '../config.js';
import { sessionStore } from '../services/sessionStore.js';
import { runAgent } from '../services/openaiAgent/index.js';
import type {
  AssistantStreamMessageDelta,
  AssistantStreamMessageDone,
  AssistantStreamMessageStart
} from '../services/openaiAgent/requestHelpers.js';
import { OpenAIClient } from '../openaiClient.js';

/**
 * Registers synchronous and streaming chat endpoints that drive the agent workflow.
 *
 * @param app - Fastify instance powering the HTTP server.
 * @param config - Application configuration used to configure agent behaviour.
 * @param client - OpenAI client shared across requests.
 */
export const registerChatRoutes = (
  app: FastifyInstance,
  config: AppConfig,
  client: OpenAIClient
) => {
  /**
   * Serialises plan payloads for SSE transport by converting embedded Date instances to ISO strings.
   *
   * @param plan - Plan snapshot emitted by the agent callbacks.
   * @returns Plain object with ISO timestamps or null when no plan exists.
   */
  const serialisePlanForSse = (plan: Plan | null) => {
    if (!plan) {
      return null;
    }
    return {
      ...plan,
      createdAt: plan.createdAt instanceof Date ? plan.createdAt.toISOString() : plan.createdAt,
      updatedAt: plan.updatedAt instanceof Date ? plan.updatedAt.toISOString() : plan.updatedAt,
      steps: plan.steps.map((step) => ({
        ...step,
        updatedAt: step.updatedAt instanceof Date ? step.updatedAt.toISOString() : step.updatedAt
      }))
    };
  };

  /**
   * Converts CloudFormation template metadata into SSE-friendly objects with ISO timestamps.
   *
   * @param templates - Template files returned by the agent callbacks.
   * @returns Array of template summaries prepared for transport.
   */
  const serialiseTemplatesForSse = (templates: CloudFormationTemplateFile[]) =>
    templates.map((file) => ({
      ...file,
      updatedAt: file.updatedAt instanceof Date ? file.updatedAt.toISOString() : file.updatedAt
    }));

  app.post('/api/chat', async (request, reply) => {
    const result = chatRequestSchema.safeParse(request.body);
    if (!result.success) {
      return reply.status(400).send({ errors: result.error.flatten() });
    }

    const session = sessionStore.get(result.data.sessionId);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }

    // Non-streaming route: blocks until the agent finishes a full turn
    request.log.info({ sessionId: session.id }, 'chat-request:start');
    const agentResponse = await runAgent(client, config, result.data, session, request.log);
    request.log.info({ sessionId: session.id }, 'chat-request:completed');
    sessionStore.save(agentResponse.session);
    return reply.send(agentResponse);
  });

  app.post('/api/chat/stream', async (request, reply) => {
    const result = chatRequestSchema.safeParse(request.body);
    if (!result.success) {
      return reply.status(400).send({ errors: result.error.flatten() });
    }

    const session = sessionStore.get(result.data.sessionId);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }

    request.log.info({ sessionId: session.id }, 'chat-stream:start');

    reply.code(200);
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.flushHeaders?.();
    reply.hijack();

    /**
     * Emits an SSE event with JSON payload, guarding against write failures when the client disconnects.
     *
     * @param event - Event name sent to the browser.
     * @param data - Serialisable payload associated with the event.
     */
    const sendEvent = (event: string, data: unknown) => {
      try {
        reply.raw.write(`event: ${event}\n`);
        reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch (error) {
        request.log.warn({ error: String(error) }, 'chat-stream:send_failed');
      }
    };

    // Forward incremental agent state to the browser through SSE
    const callbacks = {
      onTrace: (entry: TraceEntry) => sendEvent('trace', entry),
      onDiagram: (diagram: Diagram) =>
        sendEvent('diagram', {
          ...diagram,
          updatedAt: diagram.updatedAt instanceof Date ? diagram.updatedAt.toISOString() : diagram.updatedAt
        }),
      onTemplates: (templates: CloudFormationTemplateFile[]) =>
        sendEvent('templates', serialiseTemplatesForSse(templates)),
      onPlan: (plan: Plan | null) => sendEvent('plan', serialisePlanForSse(plan)),
      onAssistantMessageStarted: ({ messageId, outputIndex }: AssistantStreamMessageStart) =>
        sendEvent('assistant_message_started', { messageId, outputIndex }),
      onAssistantMessageDelta: ({ messageId, outputIndex, contentIndex, delta }: AssistantStreamMessageDelta) =>
        sendEvent('assistant_message_delta', { messageId, outputIndex, contentIndex, delta }),
      onAssistantMessageCompleted: ({ messageId, outputIndex, contentIndex, text }: AssistantStreamMessageDone) =>
        sendEvent('assistant_message_done', { messageId, outputIndex, contentIndex, text })
    };

    try {
      const agentResponse = await runAgent(client, config, result.data, session, request.log, callbacks);
      sessionStore.save(agentResponse.session);
      sendEvent('templates', serialiseTemplatesForSse(agentResponse.session.cloudFormationFiles));
      sendEvent('final', agentResponse);
    } catch (error) {
      request.log.error({ error: String(error), sessionId: session.id }, 'chat-stream:error');
      sendEvent('error', { message: error instanceof Error ? error.message : 'Unknown error' });
    } finally {
      sendEvent('complete', {});
      reply.raw.end();
    }
  });
};
