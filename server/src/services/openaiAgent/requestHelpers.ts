// server/src/services/openaiAgent/requestHelpers.ts
// Provides shared helpers for constructing Responses API payloads and handling streaming iterations.
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type {
  Response,
  ResponseCreateParamsStreaming,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseFunctionCallArgumentsDoneEvent,
  ResponseCustomToolCallInputDeltaEvent,
  ResponseCustomToolCallInputDoneEvent,
  ResponseIncludable,
  ResponseInputItem,
  ResponseOutputItemAddedEvent,
  ResponseOutputMessage,
  ResponseReasoningSummaryTextDeltaEvent,
  ResponseReasoningSummaryTextDoneEvent,
  ResponseStreamEvent,
  ResponseCompletedEvent,
  ResponseTextDeltaEvent,
  ResponseTextDoneEvent,
  ResponseErrorEvent
} from 'openai/resources/responses/responses';
import type { TraceEntry, Diagram, CloudFormationTemplateFile, Plan } from '@openarch/schema';
import { developerPrompt } from './constants.js';
import { tools } from './tools.js';
import type { AppConfig } from '../../config.js';
import type { OpenAIClient } from '../../openaiClient.js';

/**
 * Hooks invoked while streaming Responses events so callers can mirror progress to SSE clients.
 */
export type AssistantStreamMessageStart = {
  messageId: string;
  outputIndex: number;
};

export type AssistantStreamMessageDelta = AssistantStreamMessageStart & {
  contentIndex: number;
  delta: string;
};

export type AssistantStreamMessageDone = AssistantStreamMessageStart & {
  contentIndex: number;
  text: string;
};

export type AgentStreamCallbacks = {
  onTrace?: (entry: TraceEntry) => void;
  onDiagram?: (diagram: Diagram) => void;
  onTemplates?: (templates: CloudFormationTemplateFile[]) => void;
  onPlan?: (plan: Plan | null) => void;
  onAssistantMessageStarted?: (event: AssistantStreamMessageStart) => void;
  onAssistantMessageDelta?: (event: AssistantStreamMessageDelta) => void;
  onAssistantMessageCompleted?: (event: AssistantStreamMessageDone) => void;
};

/**
 * Shared payload shape leveraged by both streaming and non-streaming Requests API calls.
 */
export type BaseRequestPayload = Omit<ResponseCreateParamsStreaming, 'stream'>;

/**
 * Builds the shared portion of every Responses API payload so streaming and blocking paths remain consistent.
 *
 * @param config - Application configuration used to read model, token limits, and temperature support.
 * @param useStore - Indicates whether the model is allowed to persist state server-side.
 * @param previousResponseId - Optional previously stored response identifier to attach for stateful runs.
 * @param conversation - Prepared input messages ready for the Responses API.
 * @param includeFields - Optional include list for additional reasoning artefacts.
 * @returns Base payload object suitable for both streaming and non-streaming calls.
 */
export const buildBaseRequestPayload = (
  config: AppConfig,
  useStore: boolean,
  previousResponseId: string | undefined,
  conversation: ResponseInputItem[],
  includeFields: ResponseIncludable[] | undefined
): BaseRequestPayload => {
  const payload: BaseRequestPayload = {
    model: config.openai.model,
    max_output_tokens: config.openai.maxOutputTokens,
    reasoning: { effort: config.openai.reasoningEffort, summary: 'auto' },
    store: useStore,
    previous_response_id: previousResponseId,
    instructions: developerPrompt,
    include: includeFields,
    input: conversation,
    tools,
    tool_choice: 'auto',
    parallel_tool_calls: false
  };

  if (config.openai.supportsTemperature && typeof config.openai.temperature === 'number') {
    payload.temperature = config.openai.temperature;
  }

  return payload;
};

/**
 * Runtime bookkeeping for streaming requests so we can de-duplicate trace entries and surface deltas.
 */
export type StreamingExecutionContext = {
  callbacks: AgentStreamCallbacks;
  isoNow: () => string;
  logger?: FastifyBaseLogger;
  sessionId: string;
  streamedReasoningItemIds: Set<string>;
  streamedToolCallIds: Set<string>;
  streamedToolArguments: Map<string, string>;
  initialAssistantText: string | undefined;
};

/**
 * Consumes the async iterator returned by the Responses API when `stream: true`, relaying notable events
 * through the provided callbacks and capturing the final assistant text.
 *
 * @param client - OpenAI client wrapper used to request the stream.
 * @param payload - Fully constructed streaming payload.
 * @param context - Mutable streaming context shared with the main agent loop.
 * @returns Final Response object along with the accumulated assistant text.
 */
export const executeStreamingRequest = async (
  client: OpenAIClient,
  payload: ResponseCreateParamsStreaming,
  context: StreamingExecutionContext
): Promise<{ response: Response; finalAssistantText: string | undefined }> => {
  const reasoningBuffers = new Map<string, string[]>();
  const toolArgumentBuffers = new Map<string, string[]>();
  const toolCallItemToCallId = new Map<string, string>();
  const messageIdsByOutputIndex = new Map<number, string>();
  const messageIdsByItemId = new Map<string, string>();
  const messageBuffers = new Map<string, string[]>();
  /**
   * Generates a durable identifier for assistant message events, falling back to timestamp-based IDs if UUID fails.
   *
   * @returns Unique identifier suitable for SSE correlation.
   */
  const generateMessageId = () => {
    try {
      return randomUUID();
    } catch {
      return `assistant-message-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }
  };
  /**
   * Registers a brand-new message entry and notifies callbacks so the UI can allocate placeholders.
   *
   * @param outputIndex - Index of the output item within the response stream.
   * @param itemId - Optional Responses API item identifier.
   * @returns Stable message identifier.
   */
  const registerMessage = (outputIndex: number, itemId?: string): string => {
    const messageId = generateMessageId();
    messageIdsByOutputIndex.set(outputIndex, messageId);
    if (itemId) {
      messageIdsByItemId.set(itemId, messageId);
    }
    messageBuffers.set(messageId, []);
    return messageId;
  };
  /**
   * Retrieves the existing message ID for the given stream location or registers a new one when absent.
   *
   * @param outputIndex - Output index tied to the streaming event.
   * @param itemId - Optional item identifier to map back to the message.
   * @returns Stable message identifier.
   */
  const ensureMessage = (outputIndex: number, itemId?: string): string => {
    if (itemId && messageIdsByItemId.has(itemId)) {
      return messageIdsByItemId.get(itemId)!;
    }
    if (messageIdsByOutputIndex.has(outputIndex)) {
      const existing = messageIdsByOutputIndex.get(outputIndex)!;
      if (itemId) {
        messageIdsByItemId.set(itemId, existing);
      }
      return existing;
    }
    const created = registerMessage(outputIndex, itemId);
    context.callbacks.onAssistantMessageStarted?.({ messageId: created, outputIndex });
    return created;
  };
  let latestMessageId: string | undefined;
  let response: Response | undefined;
  let finalAssistantText = context.initialAssistantText;

  const stream = await client.responses.create(payload);
  for await (const streamEvent of stream as AsyncIterable<ResponseStreamEvent>) {
    const event = streamEvent as ResponseStreamEvent;
    // React to each event type emitted by the Responses API to mirror progress back to the caller
    switch (event.type) {
      case 'response.output_item.added': {
        const itemEvent = event as ResponseOutputItemAddedEvent;
        const item = itemEvent.item;
        if (item.type === 'message') {
          const messageItem = item as ResponseOutputMessage;
          const messageId = registerMessage(itemEvent.output_index, messageItem.id);
          console.log(
            { sessionId: context.sessionId, messageId, outputIndex: itemEvent.output_index, ItemId: messageItem.id },
            'agent:assistant_message_started'
          );
          latestMessageId = messageId;
          context.callbacks.onAssistantMessageStarted?.({ messageId, outputIndex: itemEvent.output_index });
        }
        if (item.type === 'reasoning' && typeof item.id === 'string') {
          // Initial add event tells us to start buffering summary text for this reasoning item
          reasoningBuffers.set(item.id, []);
        }
        if (item.type === 'function_call' || item.type === 'custom_tool_call') {
          const itemId = 'id' in item && typeof item.id === 'string' ? item.id : undefined;
          const callId = typeof item.call_id === 'string' ? item.call_id : itemId;
          if (itemId && callId) {
            toolCallItemToCallId.set(itemId, callId);
          }
          const traceCallId = callId ?? itemId ?? 'unknown-call';
          if (callId) {
            context.streamedToolCallIds.add(callId);
          }
          if (itemId) {
            context.streamedToolCallIds.add(itemId);
          }
          const toolName = typeof item.name === 'string' ? item.name : 'tool_call';
          context.callbacks.onTrace?.({
            type: 'tool',
            timestamp: context.isoNow(),
            name: toolName,
            callId: traceCallId,
            phase: 'call',
            status: 'pending'
          });
        }
        break;
      }
      case 'response.reasoning_summary_text.delta': {
        const reasoningEvent = event as ResponseReasoningSummaryTextDeltaEvent;
        const buffer = reasoningBuffers.get(reasoningEvent.item_id);
        if (buffer) {
          // Accumulate partial summary text until the matching `.done` event arrives
          buffer.push(reasoningEvent.delta);
        }
        break;
      }
      case 'response.reasoning_summary_text.done': {
        const summaryEvent = event as ResponseReasoningSummaryTextDoneEvent;
        const buffered = reasoningBuffers.get(summaryEvent.item_id) ?? [];
        reasoningBuffers.delete(summaryEvent.item_id);
        context.streamedReasoningItemIds.add(summaryEvent.item_id);
        const summaryText = summaryEvent.text?.length ? summaryEvent.text : buffered.join('');
        if (summaryText.trim().length > 0) {
          const lines = summaryText
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          if (lines.length > 0) {
            // Reasoning summaries appear as timeline cards so operators see the chain of thought in real time
            context.callbacks.onTrace?.({
              type: 'reasoning',
              timestamp: context.isoNow(),
              summary: lines
            });
          }
        }
        break;
      }
      case 'response.function_call_arguments.delta': {
        const deltaEvent = event as ResponseFunctionCallArgumentsDeltaEvent;
        const chunks = toolArgumentBuffers.get(deltaEvent.item_id) ?? [];
        chunks.push(deltaEvent.delta);
        toolArgumentBuffers.set(deltaEvent.item_id, chunks);
        break;
      }
      case 'response.function_call_arguments.done': {
        const doneEvent = event as ResponseFunctionCallArgumentsDoneEvent;
        const buffered = toolArgumentBuffers.get(doneEvent.item_id) ?? [];
        toolArgumentBuffers.delete(doneEvent.item_id);
        const combined = doneEvent.arguments?.length ? doneEvent.arguments : buffered.join('');
        if (combined) {
          context.streamedToolArguments.set(doneEvent.item_id, combined);
          const callId = toolCallItemToCallId.get(doneEvent.item_id);
          if (callId) {
            context.streamedToolArguments.set(callId, combined);
          }
          // Log a truncated preview so we can debug malformed patches without dumping entire artefacts
          context.logger?.info(
            {
              sessionId: context.sessionId,
              callId: toolCallItemToCallId.get(doneEvent.item_id) ?? doneEvent.item_id,
              argumentsPreview: combined.slice(0, 240)
            },
            'agent:tool_arguments_stream'
          );
        }
        break;
      }
      case 'response.custom_tool_call_input.delta': {
        const deltaEvent = event as ResponseCustomToolCallInputDeltaEvent;
        const chunks = toolArgumentBuffers.get(deltaEvent.item_id) ?? [];
        chunks.push(deltaEvent.delta);
        toolArgumentBuffers.set(deltaEvent.item_id, chunks);
        break;
      }
      case 'response.custom_tool_call_input.done': {
        const doneEvent = event as ResponseCustomToolCallInputDoneEvent;
        const buffered = toolArgumentBuffers.get(doneEvent.item_id) ?? [];
        toolArgumentBuffers.delete(doneEvent.item_id);
        const combined = doneEvent.input?.length ? doneEvent.input : buffered.join('');
        if (combined) {
          context.streamedToolArguments.set(doneEvent.item_id, combined);
          const callId = toolCallItemToCallId.get(doneEvent.item_id);
          if (callId) {
            context.streamedToolArguments.set(callId, combined);
          }
          context.logger?.info(
            {
              sessionId: context.sessionId,
              callId: toolCallItemToCallId.get(doneEvent.item_id) ?? doneEvent.item_id,
              argumentsPreview: combined.slice(0, 240)
            },
            'agent:custom_tool_input_stream'
          );
        }
        break;
      }
      case 'response.output_text.delta': {
        const textEvent = event as ResponseTextDeltaEvent;
        if (textEvent.delta) {
          const messageId = ensureMessage(textEvent.output_index, textEvent.item_id);
          const buffer = messageBuffers.get(messageId) ?? [];
          buffer.push(textEvent.delta);
          messageBuffers.set(messageId, buffer);
          latestMessageId = messageId;
          finalAssistantText = buffer.join('');
          context.callbacks.onAssistantMessageDelta?.({
            messageId,
            outputIndex: textEvent.output_index,
            contentIndex: textEvent.content_index,
            delta: textEvent.delta
          });
        }
        break;
      }
      case 'response.output_text.done': {
        const textDoneEvent = event as ResponseTextDoneEvent;
        const messageId = ensureMessage(textDoneEvent.output_index, textDoneEvent.item_id);
        console.log(
          { sessionId: context.sessionId, messageId, outputIndex: textDoneEvent.output_index, ItemId: textDoneEvent.item_id },
          'agent:assistant_message_completed'
        );
        const text = textDoneEvent.text ?? messageBuffers.get(messageId)?.join('') ?? '';
        messageBuffers.set(messageId, [text]);
        latestMessageId = messageId;
        finalAssistantText = text;
        context.callbacks.onAssistantMessageCompleted?.({
          messageId,
          outputIndex: textDoneEvent.output_index,
          contentIndex: textDoneEvent.content_index,
          text
        });
        break;
      }
      case 'response.completed': {
        // Carry the terminal response object back to the main agent loop for post-processing
        const completedEvent = event as ResponseCompletedEvent;
        response = completedEvent.response;
        break;
      }
      case 'error': {
        // Surface API-level streaming faults immediately so the caller can terminate the turn
        const errorEvent = event as ResponseErrorEvent;
        throw new Error(errorEvent.message ?? 'Streaming response error');
      }
      default:
        break;
    }
  }

  if (!finalAssistantText && latestMessageId) {
    const buffered = messageBuffers.get(latestMessageId);
    if (buffered && buffered.length > 0) {
      finalAssistantText = buffered.join('');
    }
  }

  if (!response) {
    throw new Error('Streaming response ended without completion event');
  }

  return { response, finalAssistantText };
};
