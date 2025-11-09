// server/test/chatRoutes.test.ts
// Exercises session and chat routes to ensure agent responses are merged without hitting the real API.
import type { FastifyInstance } from 'fastify';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../src/server.js';
import { sessionStore } from '../src/services/sessionStore.js';
import { AppConfig } from '../src/config.js';
import type { OpenAIClient } from '../src/openaiClient.js';

const testConfig: AppConfig = {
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
    file: resolve(tmpdir(), 'openai-arch-assistant-server-test.log')
  }
};

describe('chat routes', () => {
  const resources: { app?: FastifyInstance; client?: OpenAIClient } = {};

  const buildDiagramPatch = (label: string): string =>
    [
      '*** Begin Patch',
      '*** Update File: diagram.drawio',
      '@@ -6,6 +6,7 @@',
      '        <mxCell id="0" />',
      '        <mxCell id="1" parent="0" />',
      '      </root>',
      '    </mxGraphModel>',
      `+  <!-- ${label} -->`,
      '  </diagram>',
      ' </mxfile>',
      '*** End Patch'
    ].join('\n');

  const getApp = () => {
    if (!resources.app) {
      throw new Error('Test server not initialised');
    }
    return resources.app;
  };

  const getClient = () => {
    if (!resources.client) {
      throw new Error('OpenAI client not initialised');
    }
    return resources.client;
  };

  beforeEach(() => {
    sessionStore.clear();
    const built = buildServer(testConfig);
    resources.app = built.app;
    resources.client = built.client;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (resources.app) {
      await resources.app.close();
      resources.app = undefined;
    }
    resources.client = undefined;
  });

  it('creates a session', async () => {
    const response = await getApp().inject({ method: 'POST', url: '/api/session' });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.session.id).toBeDefined();
  });

  it('reports health without mutating state', async () => {
    const response = await getApp().inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('processes a chat turn with mocked OpenAI output', async () => {
    const sessionResponse = await getApp().inject({ method: 'POST', url: '/api/session' });
    const sessionPayload = sessionResponse.json();
    const sessionId = sessionPayload.session.id as string;

    const baseSession = sessionStore.get(sessionId)!;
    const originalDiagramXml = baseSession.diagram.xml;
    const patch = buildDiagramPatch('Added compute node');

    const createSpy = vi.spyOn(getClient().responses, 'create');
    // Mock two streaming iterations: one tool call and a follow-up assistant response with reasoning
    createSpy
      .mockResolvedValueOnce({
        output_text: '',
        output: [
          {
            type: 'custom_tool_call',
            name: 'apply_diagram_patch',
            input: patch,
            call_id: 'call-1'
          }
        ]
      } as any)
      .mockResolvedValueOnce({
        output_text: 'Added compute node.',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Added compute node.'
              }
            ]
          }
        ]
      } as any);

    const chatResponse = await getApp().inject({
      method: 'POST',
      url: '/api/chat',
      payload: { sessionId, prompt: 'Add an S3 bucket' }
    });

    expect(chatResponse.statusCode).toBe(200);
    const chatPayload = chatResponse.json();
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(chatPayload.session.diagram.xml).toContain('<!-- Added compute node -->');
    expect(originalDiagramXml).not.toEqual(chatPayload.session.diagram.xml);
    expect(Array.isArray(chatPayload.trace)).toBe(true);
    const toolResults = chatPayload.trace.filter(
      (entry: any) => entry.type === 'tool' && entry.phase === 'result'
    );
    expect(toolResults.at(-1)?.status).toBe('success');
  });

  it('applies template patch to add a new CloudFormation file', async () => {
    const sessionResponse = await getApp().inject({ method: 'POST', url: '/api/session' });
    const sessionPayload = sessionResponse.json();
    const sessionId = sessionPayload.session.id as string;

    const templatePatch = [
      '*** Begin Patch',
      '*** Add File: network.yaml',
      '+AWSTemplateFormatVersion: "2010-09-09"',
      '+Description: Network stack',
      '+Resources:',
      '+  VPC:',
      '+    Type: AWS::EC2::VPC',
      '*** End Patch'
    ].join('\n');

    const createSpy = vi.spyOn(getClient().responses, 'create');
    createSpy
      .mockResolvedValueOnce({
        output_text: '',
        output: [
          {
            type: 'custom_tool_call',
            name: 'apply_template_patch',
            input: templatePatch,
            call_id: 'call-1'
          }
        ]
      } as any)
      .mockResolvedValueOnce({
        output_text: 'Template initialized.',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Template initialized.'
              }
            ]
          }
        ]
      } as any);

    const chatResponse = await getApp().inject({
      method: 'POST',
      url: '/api/chat',
      payload: { sessionId, prompt: 'Start with an S3 bucket template.' }
    });

    expect(chatResponse.statusCode).toBe(200);
    const chatPayload = chatResponse.json();
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(chatPayload.session.cloudFormationFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'network.yaml',
          template: expect.objectContaining({ templateYaml: expect.stringContaining('Network stack') })
        })
      ])
    );
  });

  it('returns patch failure output so the model can retry', async () => {
    const sessionResponse = await getApp().inject({ method: 'POST', url: '/api/session' });
    const sessionPayload = sessionResponse.json();
    const sessionId = sessionPayload.session.id as string;

    const originalDiagram = sessionStore.get(sessionId)!.diagram.xml;
    const invalidPatch = ['*** Begin Patch', '*** Update File: diagram.drawio', '@@', '-bogus', '+bogus-updated', '*** End Patch'].join('\n');

    const createSpy = vi.spyOn(getClient().responses, 'create');
    createSpy
      .mockResolvedValueOnce({
        output_text: '',
        output: [
          {
            type: 'custom_tool_call',
            name: 'apply_diagram_patch',
            input: invalidPatch,
            call_id: 'call-1'
          }
        ]
      } as any)
      .mockResolvedValueOnce({
        output_text: 'Patch did not apply; retrying.',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: 'Patch did not apply; retrying.'
              }
            ]
          }
        ]
      } as any);

    const chatResponse = await getApp().inject({
      method: 'POST',
      url: '/api/chat',
      payload: { sessionId, prompt: 'Update the diagram.' }
    });

    expect(chatResponse.statusCode).toBe(200);
    expect(createSpy).toHaveBeenCalledTimes(2);

    const chatPayload = chatResponse.json();
    expect(chatPayload.session.diagram.xml).toBe(originalDiagram);
    expect(Array.isArray(chatPayload.trace)).toBe(true);
    const toolEntries = chatPayload.trace.filter((entry: any) => entry.type === 'tool');
    expect(toolEntries.length).toBeGreaterThan(0);
    const resultEntry = toolEntries.find((entry: any) => entry.phase === 'result');
    expect(resultEntry).toMatchObject({ status: 'error', errorType: 'patch_failed' });
    expect(resultEntry.message).toBeTruthy();
    expect(resultEntry.hint).toContain('read_diagram');
    expect(resultEntry.patchPreview).toContain('bogus');
  });

  it('streams agent events via SSE', async () => {
    const sessionResponse = await getApp().inject({ method: 'POST', url: '/api/session' });
    const sessionPayload = sessionResponse.json();
    const sessionId = sessionPayload.session.id as string;

    const patch = buildDiagramPatch('Streamed node');

    const createSpy = vi.spyOn(getClient().responses, 'create');
    createSpy
      .mockResolvedValueOnce({
        [Symbol.asyncIterator]: async function* () {
          yield {
            type: 'response.output_item.added',
            output_index: 0,
            item: {
              type: 'custom_tool_call',
              id: 'fc-1',
              call_id: 'call-1',
              name: 'apply_diagram_patch',
              input: ''
            }
          };
          yield {
            type: 'response.custom_tool_call_input.delta',
            item_id: 'fc-1',
            output_index: 0,
            delta: patch
          };
          yield {
            type: 'response.custom_tool_call_input.done',
            item_id: 'fc-1',
            output_index: 0,
            input: patch
          };
          yield {
            type: 'response.completed',
            response: {
              id: 'resp-1',
              output_text: '',
              output: [
                {
                  type: 'custom_tool_call',
                  id: 'fc-1',
                  name: 'apply_diagram_patch',
                  input: '',
                  call_id: 'call-1'
                }
              ],
              status: 'completed'
            }
          };
        }
      } as any)
      .mockResolvedValueOnce({
        [Symbol.asyncIterator]: async function* () {
          yield {
            type: 'response.output_item.added',
            output_index: 0,
            item: {
              type: 'reasoning',
              id: 'rs-1',
              summary: []
            }
          };
          yield {
            type: 'response.reasoning_summary_text.delta',
            item_id: 'rs-1',
            output_index: 0,
            summary_index: 0,
            delta: '**Summarising**'
          };
          yield {
            type: 'response.reasoning_summary_text.done',
            item_id: 'rs-1',
            output_index: 0,
            summary_index: 0,
            text: '**Summarising**'
          };
          yield {
            type: 'response.output_item.added',
            output_index: 1,
            item: {
              type: 'message',
              id: 'msg-1',
              role: 'assistant',
              status: 'in_progress',
              content: []
            }
          };
          yield {
            type: 'response.output_text.delta',
            item_id: 'msg-1',
            output_index: 1,
            content_index: 0,
            delta: 'Streamed update.'
          };
          yield {
            type: 'response.output_text.done',
            item_id: 'msg-1',
            output_index: 1,
            content_index: 0,
            text: 'Streamed update.'
          };
          yield {
            type: 'response.completed',
            response: {
              id: 'resp-2',
              output_text: 'Streamed update.',
              output: [
                {
                  id: 'rs-1',
                  type: 'reasoning',
                  summary: [
                    {
                      type: 'summary_text',
                      text: '**Summarising**'
                    }
                  ]
                },
                {
                  id: 'msg-1',
                  type: 'message',
                  role: 'assistant',
                  content: [
                    {
                      type: 'output_text',
                      text: 'Streamed update.'
                    }
                  ],
                  status: 'completed'
                }
              ],
              status: 'completed'
            }
          };
        }
      } as any);

    const response = await getApp().inject({
      method: 'POST',
      url: '/api/chat/stream',
      payload: { sessionId, prompt: 'Stream update' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(createSpy).toHaveBeenCalledTimes(2);

    const bodyChunks = response.body.split('\n\n').filter((chunk) => chunk.trim().length > 0);
    expect(bodyChunks.some((chunk) => chunk.includes('event: trace'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: diagram'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: templates'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: assistant_message_started'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: assistant_message_delta'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: assistant_message_done'))).toBe(true);
    expect(bodyChunks.some((chunk) => chunk.includes('event: final'))).toBe(true);
  });
});
