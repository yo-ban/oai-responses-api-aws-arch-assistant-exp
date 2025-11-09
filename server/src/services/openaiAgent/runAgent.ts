// server/src/services/openaiAgent/runAgent.ts
// Primary orchestration loop that coordinates the OpenAI Responses API with local tool execution.
import type { FastifyBaseLogger } from 'fastify';
import type {
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseCreateParamsStreaming,
  ResponseFunctionToolCall,
  ResponseCustomToolCall,
  ResponseIncludable,
  ResponseInputItem,
  ResponseOutputMessage
} from 'openai/resources/responses/responses';
import {
  assistantTextSchema,
  diagramSchema,
  type ChatRequest,
  type ChatResponse,
  type SessionState,
  type TraceEntry,
} from '@openarch/schema';
import { OpenAIClient } from '../../openaiClient.js';
import { AppConfig } from '../../config.js';
import { MAX_TOOL_ITERATIONS } from './constants.js';
import type { ToolExecution } from './toolExecutor.js';
import { executeToolCall } from './toolExecutor.js';
import { buildConversationInput, extractTextFromMessage, asAssistantInputMessage } from './conversation.js';
import {
  buildBaseRequestPayload,
  executeStreamingRequest,
  type AgentStreamCallbacks
} from './requestHelpers.js';
import { summarisePlanForTelemetry } from './plan.js';

export type { AgentStreamCallbacks } from './requestHelpers.js';

/**
 * Coerces raw assistant text into a valid schema object so downstream consumers
 * never see an empty assistant turn.
 *
 * @param outputText - Text collected from the Responses API, possibly undefined when the model finished via tools.
 * @returns Assistant message payload with a fallback string when the model stayed silent.
 */
const normaliseAssistantMessage = (outputText: string | undefined | null) =>
  assistantTextSchema.parse({
    role: 'assistant',
    content: outputText?.trim() || 'Change applied.'
  });

/**
 * Reduces arbitrary tool executor payloads into the limited set of statuses we surface in the timeline.
 *
 * @param output - Raw tool result returned by the executor.
 * @returns Simplified status string consumed by the trace UI.
 */
const normaliseToolStatus = (output: unknown): 'success' | 'error' | 'pending' => {
  if (output && typeof output === 'object') {
    const status = (output as Record<string, unknown>).status;
    if (status === 'error') {
      return 'error';
    }
    if (typeof status === 'string') {
      return 'success';
    }
  }
  return 'success';
};

/**
 * Extracts summary strings from reasoning output items so the UI can display concise, human-readable bullets.
 *
 * The Responses API may populate either the `summary` or legacy `content` field depending on model behaviour, so
 * we inspect both collections defensively.
 *
 * @param item - Reasoning output item received from the Responses API.
 * @returns Array of summary lines (may be empty when the model omitted summaries).
 */
const summariseReasoning = (item: ResponseInputItem): string[] => {
  const record = item as unknown as Record<string, unknown>;
  const rawSummary = record.summary;
  const summary: string[] = [];

  if (Array.isArray(rawSummary)) {
    for (const entry of rawSummary) {
      if (entry && typeof entry === 'object') {
        const typed = entry as Record<string, unknown>;
        if (typeof typed.text === 'string') {
          summary.push(typed.text);
        }
      }
    }
  }

  if (summary.length > 0) {
    return summary;
  }

  const rawContent = record.content;
  if (Array.isArray(rawContent)) {
    for (const entry of rawContent) {
      if (entry && typeof entry === 'object') {
        const typed = entry as Record<string, unknown>;
        if (typeof typed.text === 'string') {
          summary.push(typed.text);
        }
      }
    }
  }

  return summary;
};


/**
 * Runs a complete agent iteration: constructs the Responses API request, streams intermediate updates when possible,
 * executes tool calls, and finalises the session state.
 *
 * @param client - OpenAI client wrapper used to call the Responses API.
 * @param config - Application configuration containing model selection and limits.
 * @param request - Incoming chat request describing user input and optional artefact edits.
 * @param session - Current session snapshot that will be mutated with new history/artefacts.
 * @param logger - Optional Fastify logger for operational telemetry.
 * @param callbacks - Optional streaming hooks for SSE so the UI can stay in sync mid-turn.
 * @returns Completed chat response with assistant message, merged session state, and full trace log.
 */
export const runAgent = async (
  client: OpenAIClient,
  config: AppConfig,
  request: ChatRequest,
  session: SessionState,
  logger?: FastifyBaseLogger,
  callbacks?: AgentStreamCallbacks
): Promise<ChatResponse> => {
  let workingSession: SessionState = {
    ...session,
    history: [...session.history],
    openAi: session.openAi ?? {}
  };

  if (request.userDiagram) {
    // Persist the caller-supplied diagram so the next turn reflects client edits
    workingSession.diagram = diagramSchema.parse(request.userDiagram);
  }

  if (request.prompt) {
    // Standard text prompt from the user takes precedence when present
    workingSession.history.push({ role: 'user', content: request.prompt });
  } else if (request.userDiagram) {
    // When only the diagram changes, synthesise a helper message so the model reacts
    workingSession.history.push({
      role: 'user',
      content: 'The architecture diagram has been updated. Please review and apply necessary CloudFormation changes.'
    });
  }

  const useStore = config.openai.storeResponses;
  let previousResponseId = useStore ? workingSession.openAi?.previousResponseId : undefined;
  const conversationMode: 'full' | 'latest' = useStore && previousResponseId ? 'latest' : 'full';
  const storedConversation =
    !useStore && Array.isArray(workingSession.openAi?.conversationBuffer)
      ? (workingSession.openAi?.conversationBuffer as ResponseInputItem[])
      : undefined;

  // Build the prompt payload the model will see. Stateless runs reuse the cached stream while stateful runs rebuild
  // from the textual history (shipping only the latest user+assistant pair when possible to reduce token churn).
  let conversation: ResponseInputItem[] = storedConversation ? [...storedConversation] : [];
  if (conversation.length === 0) {
    conversation = buildConversationInput(workingSession.history, conversationMode);
    if (conversation.length === 0) {
      // Fallback to the full history when the latest-window optimisation produced no messages (e.g. brand new session)
      conversation = buildConversationInput(workingSession.history, 'full');
    }
  }

  // Always append the latest user message so the model answers the current prompt; cached buffers intentionally omit it.
  const latestHistoryEntry =
    workingSession.history.length > 0
      ? workingSession.history[workingSession.history.length - 1]
      : undefined;
  if (latestHistoryEntry?.role === 'user') {
    conversation.push({
      type: 'message',
      role: 'user',
      content: latestHistoryEntry.content
    });
  }

  const isoNow = () => new Date().toISOString();
  // Track streamed identifiers so we avoid emitting duplicate trace entries later
  const streamedReasoningItemIds = new Set<string>();
  const streamedToolCallIds = new Set<string>();
  const streamedToolArguments = new Map<string, string>();

  let finalAssistantText: string | undefined;
  const collectedAssistantMessages: string[] = [];
  let latestResponseId: string | undefined;
  const trace: TraceEntry[] = [];

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration += 1) {
    // Each pass either produces a final assistant reply or triggers a tool call that loops back through the model
    logger?.info({ iteration, sessionId: session.id }, 'agent:iteration:start');
    let response: Response | undefined;

    const includeFields: ResponseIncludable[] | undefined = useStore
      ? undefined
      : (['reasoning.encrypted_content'] as ResponseIncludable[]);

    const basePayload = buildBaseRequestPayload(
      config,
      useStore,
      previousResponseId,
      conversation,
      includeFields
    );

    if (callbacks) {
      const streamingPayload: ResponseCreateParamsStreaming = {
        ...basePayload,
        stream: true
      };

      // Kick off the streaming iterator so SSE clients receive reasoning/tool/assistant deltas immediately.
      const streamingResult = await executeStreamingRequest(client, streamingPayload, {
        callbacks,
        isoNow,
        logger,
        sessionId: session.id,
        streamedReasoningItemIds,
        streamedToolCallIds,
        streamedToolArguments,
        initialAssistantText: finalAssistantText
      });

      response = streamingResult.response;
      finalAssistantText = streamingResult.finalAssistantText;
    } else {
      const nonStreamingPayload = basePayload as ResponseCreateParamsNonStreaming;
      response = await client.responses.create(nonStreamingPayload);
    }

    logger?.info(
      {
        iteration,
        sessionId: session.id,
        outputTypes: (response.output ?? []).map((item) => item.type),
        hasOutputText: Boolean(response.output_text),
        status: response.status
      },
      'agent:iteration:response'
    );

    latestResponseId = response.id ?? latestResponseId;
    if (useStore && response.id) {
      previousResponseId = response.id;
    }

    // Default to finishing the turn unless we discover function calls in the streamed output
    let toolInvoked = false;

    const outputItems = (response.output ?? []) as Array<
      ResponseOutputMessage | ResponseInputItem | ResponseFunctionToolCall | ResponseCustomToolCall
    >;

    for (const item of outputItems) {
      if (item.type === 'message') {
        let text = extractTextFromMessage(item as ResponseOutputMessage);
        if (!text && response.output_text && response.output_text.trim().length > 0) {
          text = response.output_text.trim();
        }
        if (!text && finalAssistantText && finalAssistantText.trim().length > 0) {
          text = finalAssistantText.trim();
        }
        if (text) {
          finalAssistantText = text;
          collectedAssistantMessages.push(text);
        } else {
          collectedAssistantMessages.push('');
        }
        // Persist the assistant turn so the next iteration contains all context
        conversation.push(asAssistantInputMessage(text ?? ''));
      }

      if (item.type === 'reasoning') {
        const reasoningItem = item as ResponseInputItem;
        conversation.push(reasoningItem);
        const summary = summariseReasoning(reasoningItem);
        if (summary.length > 0) {
          const reasoningId = (reasoningItem as { id?: string }).id;
          const alreadyStreamed = typeof reasoningId === 'string' && streamedReasoningItemIds.has(reasoningId);
          const entry: TraceEntry = {
            type: 'reasoning',
            timestamp: isoNow(),
            summary
          };
          trace.push(entry);
          // Avoid double-emitting summaries that were already pushed via SSE
          if (!alreadyStreamed) {
            callbacks?.onTrace?.(entry);
          }
        }
      }

      if (item.type === 'function_call' || item.type === 'custom_tool_call') {
        toolInvoked = true;

        const isCustomCall = item.type === 'custom_tool_call';
        const functionCall = item as ResponseFunctionToolCall;
        const customCall = item as ResponseCustomToolCall;
        const callName = isCustomCall ? customCall.name : functionCall.name;
        const callId = isCustomCall ? customCall.call_id : functionCall.call_id;

        // Record every identifier the API provides so streamed events and final payload stay correlated
        const callIdentifiers: string[] = [];
        if (typeof callId === 'string' && callId.length > 0) {
          callIdentifiers.push(callId);
        }
        const callItemId = (item as { id?: string }).id;
        if (typeof callItemId === 'string' && callItemId.length > 0) {
          callIdentifiers.push(callItemId);
        }

        const rawArgumentsFromResponse = isCustomCall
          ? typeof customCall.input === 'string' && customCall.input.length > 0
            ? customCall.input
            : undefined
          : typeof functionCall.arguments === 'string' && functionCall.arguments.length > 0
            ? functionCall.arguments
            : undefined;

        // Favour streamed argument chunks when present; otherwise fall back to the final payload
        let effectiveArguments = rawArgumentsFromResponse;
        if (!effectiveArguments) {
          for (const identifier of callIdentifiers) {
            const candidate = streamedToolArguments.get(identifier);
            if (candidate && candidate.length > 0) {
              effectiveArguments = candidate;
              break;
            }
          }
        }

        let parsedArguments: unknown;
        let packagedArguments: string | undefined = effectiveArguments;
        const isPatchTool = callName === 'apply_diagram_patch' || callName === 'apply_template_patch';
        const customInput = isCustomCall ? effectiveArguments ?? '' : undefined;

        if (isCustomCall) {
          let wrapper: Record<string, unknown>;

          if (isPatchTool) {
            wrapper = { patch: customInput ?? '' };
          } else {
            wrapper = { input: customInput ?? '' };
          }

          parsedArguments = wrapper;
          packagedArguments = JSON.stringify(wrapper);
        } else if (effectiveArguments) {
          try {
            parsedArguments = JSON.parse(effectiveArguments);
          } catch (error) {
            logger?.warn({ sessionId: session.id, error: String(error) }, 'agent:function_args_parse_error');
          }
        }

        if (callName === 'apply_diagram_patch') {
          // Surface patch snippets so we can inspect malformed diffs in the server logs
          const patchSource = isCustomCall
            ? customInput
            : parsedArguments && typeof parsedArguments === 'object'
              ? (parsedArguments as Record<string, unknown>).patch
              : undefined;
          logger?.info(
            {
              sessionId: session.id,
              patch: typeof patchSource === 'string' ? patchSource : null
            },
            'agent:apply_diagram_patch'
          );
        }

        const callIdForTrace =
          typeof callId === 'string' && callId.length > 0
            ? callId
            : callIdentifiers.length > 0
              ? callIdentifiers[0]
              : 'unknown-call';
        const callArgumentsForTrace = isCustomCall ? customInput ?? '' : parsedArguments ?? effectiveArguments;
        const hasStreamedCall = callIdentifiers.some((identifier) => streamedToolCallIds.has(identifier));

        const callEntry: TraceEntry = {
          type: 'tool',
          timestamp: isoNow(),
          name: callName,
          callId: callIdForTrace,
          phase: 'call',
          status: 'pending',
          arguments: callArgumentsForTrace
        };
        trace.push(callEntry);
        // Only send the timeline entry if the SSE pass did not already broadcast it
        if (!hasStreamedCall) {
          callbacks?.onTrace?.(callEntry);
        }

        // Mirror tool request details into the conversation so the follow-up model call sees the invocation
        if (!packagedArguments) {
          packagedArguments = isCustomCall ? JSON.stringify({ input: customInput ?? '' }) : '';
        }

        conversation.push({
          type: 'function_call',
          call_id: callId ?? callIdForTrace,
          name: callName,
          arguments: packagedArguments
        });

        const callForExecution: ResponseFunctionToolCall = isCustomCall
          ? {
            type: 'function_call',
            id: (customCall as { id?: string }).id,
            call_id: callId ?? callIdForTrace,
            name: callName,
            arguments: packagedArguments
          }
          : packagedArguments && packagedArguments !== functionCall.arguments
            ? ({ ...functionCall, arguments: packagedArguments } as ResponseFunctionToolCall)
            : functionCall;

        const execution: ToolExecution = executeToolCall(callForExecution, workingSession);
        workingSession = execution.session;
        logger?.info({ call: callName, sessionId: session.id }, 'agent:tool_invoked');
        if (callName === 'apply_diagram_patch') {
          logger?.info(
            {
              sessionId: session.id,
              diagramLength: execution.session.diagram.xml.length
            },
            'agent:apply_diagram_patch_applied'
          );
        }
        // Feed the structured result straight back to the model so it can react within the same turn
        conversation.push({
          type: 'function_call_output',
          call_id: callId ?? callIdForTrace,
          output: JSON.stringify(execution.output)
        });

        const status = normaliseToolStatus(execution.output);
        let message: string | undefined;
        let errorType: string | undefined;
        let hint: string | undefined;
        let patchPreview: string | undefined;

        // Pull optional metadata off the tool output so operators see useful context in the timeline
        if (execution.output && typeof execution.output === 'object') {
          const record = execution.output as Record<string, unknown>;
          message = typeof record.message === 'string' ? record.message : undefined;
          errorType = typeof record.errorType === 'string' ? record.errorType : undefined;
          hint = typeof record.hint === 'string' ? record.hint : undefined;
          patchPreview = typeof record.patchPreview === 'string' ? record.patchPreview : undefined;
        }

        const resultEntry: TraceEntry = {
          type: 'tool',
          timestamp: isoNow(),
          name: callName,
          callId: callIdForTrace,
          phase: 'result',
          status,
          message,
          output: execution.output,
          errorType,
          hint,
          patchPreview
        };
        trace.push(resultEntry);
        callbacks?.onTrace?.(resultEntry);

        if (status === 'success') {
        if (callName === 'update_plan') {
          const planSummary = summarisePlanForTelemetry(execution.session.plan);
          logger?.info({ sessionId: session.id, plan: planSummary }, 'agent:plan_updated');
          callbacks?.onPlan?.(execution.session.plan ?? null);
        }
        if (callName === 'apply_diagram_patch') {
          // Forward canonical diagram updates to the SSE stream for immediate UI refresh
          callbacks?.onDiagram?.(execution.session.diagram);
        }
        if (callName === 'apply_template_patch') {
          callbacks?.onTemplates?.(execution.session.cloudFormationFiles);
        }
        }
      }
    }

    if (!toolInvoked) {
      if (!finalAssistantText || finalAssistantText.trim().length === 0) {
        logger?.warn(
          {
            sessionId: session.id,
            iteration,
            outputTypes: (response.output ?? []).map((item) => item.type),
            hasOutputText: Boolean(response.output_text)
          },
          'agent:no_final_message'
        );
        const fallbackText = response.output_text && response.output_text.trim().length > 0
          ? response.output_text.trim()
          : 'Change applied.';
        finalAssistantText = fallbackText;
      }
      // No tools were triggered, so we can break out and return the assistant reply to the caller
      break;
    }
  }

  const defaultAssistantText =
    finalAssistantText && finalAssistantText.trim().length > 0
      ? finalAssistantText.trim()
      : 'Change applied.';
  const messagesToPersist =
    collectedAssistantMessages.length > 0
      ? collectedAssistantMessages.map((text) => {
        const trimmed = text?.trim?.() ?? '';
        return trimmed.length > 0 ? trimmed : defaultAssistantText;
      })
      : [defaultAssistantText];

  finalAssistantText = messagesToPersist[messagesToPersist.length - 1] ?? defaultAssistantText;

  const normalisedMessages = messagesToPersist.map((text) => normaliseAssistantMessage(text));
  for (const message of normalisedMessages) {
    // Persist assistant messages individually so the transcript mirrors streaming updates
    workingSession.history.push(message);
  }

  const assistantMessage = normalisedMessages[normalisedMessages.length - 1];
  logger?.info({ sessionId: session.id }, 'agent:complete');

  if (useStore) {
    // `store=true`: stash only the response id so the platform retrieves prior turns server-side.
    workingSession.openAi = {
      previousResponseId: latestResponseId
    } as SessionState['openAi'];
  } else {
    // `store=false`: persist the full streaming transcript so the next request can replay OpenAI's conversation format.
    const nextOpenAiState: Record<string, unknown> = { ...(workingSession.openAi ?? {}) };
    delete nextOpenAiState.previousResponseId;
    nextOpenAiState.conversationBuffer = conversation;
    workingSession.openAi = nextOpenAiState as SessionState['openAi'];
  }

  return {
    message: assistantMessage,
    session: workingSession,
    trace
  };
};
