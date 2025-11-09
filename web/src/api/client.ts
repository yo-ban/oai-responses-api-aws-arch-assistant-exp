// web/src/api/client.ts
// Wraps backend HTTP calls with schema validation so the UI always receives trustworthy data.
import { chatResponseSchema, sessionEnvelopeSchema, planSchema } from '@openarch/schema';
import type {
  ChatRequest,
  ChatResponse,
  SessionEnvelope,
  TraceEntry,
  Diagram,
  CloudFormationTemplateFile,
  Plan
} from '@openarch/schema';

const BASE_URL = '/api';

/**
 * Standardises fetch response handling and schema validation.
 *
 * @param response - Fetch API response to validate.
 * @param parser - Schema parser applied to the decoded JSON payload.
 * @returns Parsed payload if the request succeeded.
 */
const handleResponse = async <T>(response: Response, parser: (input: unknown) => T): Promise<T> => {
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Request failed: ${response.status} ${text}`);
  }
  const payload = await response.json();
  return parser(payload);
};

/**
 * Bootstraps a brand-new session and returns the initial envelope.
 *
 * @returns Validated session envelope.
 */
export const createSession = async (): Promise<SessionEnvelope> => {
  return handleResponse(
    await fetch(`${BASE_URL}/session`, {
      method: 'POST'
    }),
    (payload) => sessionEnvelopeSchema.parse(payload)
  );
};

/**
 * Imports a previously exported session archive and returns the hydrated session envelope.
 *
 * @param file - ZIP archive created by the export workflow.
 * @returns Validated session envelope.
 */
export const importSessionArchive = async (file: File): Promise<SessionEnvelope> => {
  const formData = new FormData();
  formData.append('archive', file);
  return handleResponse(
    await fetch(`${BASE_URL}/import`, {
      method: 'POST',
      body: formData
    }),
    (payload) => sessionEnvelopeSchema.parse(payload)
  );
};

/**
 * Retrieves an existing session payload by ID.
 *
 * @param id - Session identifier provided by the server.
 * @returns Validated session envelope.
 */
export const getSession = async (id: string): Promise<SessionEnvelope> => {
  return handleResponse(
    await fetch(`${BASE_URL}/session/${id}`),
    (payload) => sessionEnvelopeSchema.parse(payload)
  );
};

/**
 * Executes a non-streaming chat turn and returns the full response payload.
 *
 * @param body - Chat request describing the user prompt and artefact edits.
 * @returns Parsed chat response.
 */
export const sendChat = async (body: ChatRequest): Promise<ChatResponse> => {
  return handleResponse(
    await fetch(`${BASE_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }),
    (payload) => chatResponseSchema.parse(payload)
  );
};

/**
 * Splits an SSE block into its event name and JSON payload text.
 *
 * @param chunk - Raw SSE chunk text.
 * @returns Parsed event name and data string.
 */
const parseSseChunk = (chunk: string) => {
  const lines = chunk.split('\n');
  let event: string | null = null;
  let data = '';
  for (const line of lines) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      if (data) {
        data += '\n';
      }
      // Preserve multi-line payloads so JSON.parse receives the complete object
      data += line.slice(5).trim();
    }
  }
  return { event, data };
};

export type ChatStreamHandlers = {
  onTrace?: (entry: TraceEntry) => void;
  onDiagram?: (diagram: Diagram) => void;
  onTemplates?: (templates: CloudFormationTemplateFile[]) => void;
  onPlan?: (plan: Plan | null) => void;
  onAssistantMessageStarted?: (event: { messageId: string; outputIndex: number }) => void;
  onAssistantMessageDelta?: (event: {
    messageId: string;
    outputIndex: number;
    contentIndex: number;
    delta: string;
  }) => void;
  onAssistantMessageDone?: (event: {
    messageId: string;
    outputIndex: number;
    contentIndex: number;
    text: string;
  }) => void;
  onFinal?: (response: ChatResponse) => void;
  onError?: (message: string) => void;
};

/**
 * Subscribes to the server's SSE stream and dispatches semantic events to the provided handlers.
 *
 * @param body - Chat request payload.
 * @param handlers - Callback hooks for semantic streaming events.
 * @param signal - Optional abort signal to cancel the stream.
 * @returns Promise resolved when the stream ends or is aborted.
 */
export const streamChat = async (
  body: ChatRequest,
  handlers: ChatStreamHandlers,
  signal?: AbortSignal
) => {
  const response = await fetch(`${BASE_URL}/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stream request failed: ${response.status} ${text}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Streaming not supported by this browser.');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    let separatorIndex: number;
    while ((separatorIndex = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex).trim();
      buffer = buffer.slice(separatorIndex + 2);
      if (!rawEvent) {
        continue;
      }
      // Each SSE block is parsed individually before dispatching to the relevant handler
      const { event, data } = parseSseChunk(rawEvent);
      if (!event) {
        continue;
      }
      if (event === 'ping') {
        continue;
      }
      try {
        const payload = data ? JSON.parse(data) : null;
        switch (event) {
          case 'trace':
            handlers.onTrace?.(payload as TraceEntry);
            break;
          case 'diagram':
            handlers.onDiagram?.(payload as Diagram);
            break;
          case 'templates':
            handlers.onTemplates?.(payload as CloudFormationTemplateFile[]);
            break;
          case 'plan': {
            const parsedPlan = payload === null ? null : planSchema.parse(payload);
            handlers.onPlan?.(parsedPlan);
            break;
          }
          case 'assistant_message_started': {
            if (payload && typeof payload.messageId === 'string') {
              handlers.onAssistantMessageStarted?.({
                messageId: payload.messageId,
                outputIndex: typeof payload.outputIndex === 'number' ? payload.outputIndex : 0
              });
            }
            break;
          }
          case 'assistant_message_delta': {
            const delta = typeof payload?.delta === 'string' ? payload.delta : '';
            if (delta && typeof payload?.messageId === 'string') {
              handlers.onAssistantMessageDelta?.({
                messageId: payload.messageId,
                outputIndex: typeof payload.outputIndex === 'number' ? payload.outputIndex : 0,
                contentIndex: typeof payload.contentIndex === 'number' ? payload.contentIndex : 0,
                delta
              });
            }
            break;
          }
          case 'assistant_message_done': {
            if (payload && typeof payload.messageId === 'string') {
              handlers.onAssistantMessageDone?.({
                messageId: payload.messageId,
                outputIndex: typeof payload.outputIndex === 'number' ? payload.outputIndex : 0,
                contentIndex: typeof payload.contentIndex === 'number' ? payload.contentIndex : 0,
                text: typeof payload.text === 'string' ? payload.text : ''
              });
            }
            break;
          }
          case 'final':
            handlers.onFinal?.(chatResponseSchema.parse(payload));
            break;
          case 'error':
            handlers.onError?.((payload as { message?: string })?.message ?? 'Stream error');
            break;
          case 'complete':
            return;
          default:
            break;
        }
      } catch (error) {
        handlers.onError?.(error instanceof Error ? error.message : 'Stream parse error');
      }
    }
  }
};

/**
 * Downloads a full session payload for archival/export workflows.
 *
 * @param id - Session identifier to export.
 * @returns Validated session envelope.
 */
export const exportSession = async (id: string): Promise<SessionEnvelope> => {
  return handleResponse(
    await fetch(`${BASE_URL}/export/${id}`),
    (payload) => sessionEnvelopeSchema.parse(payload)
  );
};
