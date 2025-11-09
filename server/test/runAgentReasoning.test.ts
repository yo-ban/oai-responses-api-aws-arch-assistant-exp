// server/test/runAgentReasoning.test.ts
// Ensures runAgent preserves full conversation context for stateless conversations.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { OpenAIClient } from '../src/openaiClient.js';
import type { AppConfig } from '../src/config.js';
import { runAgent } from '../src/services/openaiAgent/runAgent.js';
import { sessionStore } from '../src/services/sessionStore.js';

const statelessConfig: AppConfig = {
  port: 0,
  openai: {
    apiKey: 'test-key',
    model: 'o4-mini',
    maxOutputTokens: 800,
    reasoningEffort: 'medium',
    storeResponses: false,
    supportsTemperature: false
  },
  logger: {
    level: 'silent',
    file: resolve(tmpdir(), 'openai-arch-assistant-runAgent-test.log')
  }
};

describe('runAgent reasoning retention', () => {
  beforeEach(() => {
    sessionStore.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStore.clear();
  });

  it('stores and replays full conversation context when storeResponses is false', async () => {
    const createSpy = vi.fn();
    const fakeClient = { responses: { create: createSpy } } as unknown as OpenAIClient;

    createSpy.mockResolvedValueOnce({
      id: 'resp-1',
      status: 'completed',
      output_text: 'Initial answer.',
      output: [
        {
          type: 'reasoning',
          id: 'rs-1',
          summary: [{ text: 'Analyse current architecture.' }]
        },
        {
          type: 'message',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: 'Initial answer.'
            }
          ]
        }
      ]
    } as any);

    const session = sessionStore.create();

    const firstResponse = await runAgent(
      fakeClient,
      statelessConfig,
      { sessionId: session.id, prompt: 'Review the setup.' },
      session
    );

    expect(createSpy).toHaveBeenCalledTimes(1);
    const bufferedConversation = firstResponse.session.openAi?.conversationBuffer as
      | Array<Record<string, unknown>>
      | undefined;
    expect(Array.isArray(bufferedConversation)).toBe(true);
    expect(bufferedConversation?.some((item) => item.type === 'reasoning')).toBe(true);
    const bufferTail =
      bufferedConversation && bufferedConversation.length > 0
        ? bufferedConversation[bufferedConversation.length - 1]
        : null;
    expect(bufferTail && bufferTail.type === 'message' ? (bufferTail as { role?: string }).role : null).toBe(
      'assistant'
    );

    createSpy.mockReset();
    let capturedInput: unknown = null;
    createSpy.mockImplementationOnce(async (payload: any) => {
      capturedInput = payload.input;
      return {
        id: 'resp-2',
        status: 'completed',
        output_text: 'Follow-up response.',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Follow-up response.'
              }
            ]
          }
        ]
      } as any;
    });

    await runAgent(
      fakeClient,
      statelessConfig,
      { sessionId: firstResponse.session.id, prompt: 'Provide updates.' },
      firstResponse.session
    );

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(Array.isArray(capturedInput)).toBe(true);
    const inputItems = capturedInput as Array<Record<string, unknown>>;
    expect(inputItems.length).toBeGreaterThan(bufferedConversation!.length);
    expect(JSON.stringify(inputItems.slice(0, bufferedConversation!.length))).toEqual(
      JSON.stringify(bufferedConversation)
    );
    const reasoningIndex = inputItems.findIndex((item) => item.type === 'reasoning');
    expect(reasoningIndex).toBeGreaterThanOrEqual(0);
    expect(
      inputItems.some(
        (item) => item.type === 'message' && 'role' in item && (item as { role: string }).role === 'user'
      )
    ).toBe(true);
  });

  it('persists multiple assistant messages individually', async () => {
    const createSpy = vi.fn();
    const fakeClient = { responses: { create: createSpy } } as unknown as OpenAIClient;

    createSpy.mockResolvedValueOnce({
      id: 'resp-multi',
      status: 'completed',
      output_text: 'Second message.',
      output: [
        {
          id: 'msg-1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [
            {
              type: 'output_text',
              text: 'First message.'
            }
          ]
        },
        {
          id: 'msg-2',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [
            {
              type: 'output_text',
              text: 'Second message.'
            }
          ]
        }
      ]
    } as any);

    const session = sessionStore.create();
    const response = await runAgent(
      fakeClient,
      statelessConfig,
      { sessionId: session.id, prompt: 'Send two messages.' },
      session
    );

    expect(createSpy).toHaveBeenCalledTimes(1);
    const historyTail = response.session.history.slice(-2);
    expect(historyTail.map((entry) => entry.content)).toEqual(['First message.', 'Second message.']);
    expect(response.message.content).toBe('Second message.');
  });
});
