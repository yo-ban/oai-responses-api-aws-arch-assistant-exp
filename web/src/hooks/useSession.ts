// web/src/hooks/useSession.ts
// Provides a React hook that encapsulates session lifecycle, local diagram edits, and chat submissions.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Diagram, SessionState, TraceEntry, UiConfig, CloudFormationTemplateFile, Plan } from '@openarch/schema';
import { createSession, importSessionArchive, sendChat, streamChat } from '../api/client.js';
import { resolveTraceCompletionTarget } from './traceSelectors.js';

export type UseSessionState = {
  session: SessionState | null;
  diagram: Diagram | null;
  config: UiConfig | null;
  loading: boolean;
  sending: boolean;
  importing: boolean;
  error: string | null;
  sendPrompt: (prompt: string) => Promise<void>;
  applyDiagram: (diagram: Diagram) => void;
  importArchive: (file: File) => Promise<void>;
  traces: AgentTurnTrace[];
};

export type AgentTurnTrace = {
  id: string;
  anchorIndex: number;
  placement: 'pre_message' | 'post_message';
  entries: TraceEntry[];
  createdAt: string;
  hasError: boolean;
  completed: boolean;
  messageId?: string;
};

type BootstrapPayload = {
  session: SessionState;
  config: UiConfig;
};

/**
 * Manages session lifecycle, streaming chat state, and optimistic artefact updates for the UI.
 *
 * @returns Session state and interaction helpers consumed by the app shell.
 */
export const useSession = (): UseSessionState => {
  const [session, setSession] = useState<SessionState | null>(null);
  const [diagram, setDiagram] = useState<Diagram | null>(null);
  const [config, setConfig] = useState<UiConfig | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [sending, setSending] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [traces, setTraces] = useState<AgentTurnTrace[]>([]);
  const bootstrapped = useRef(false);
  const traceCounterRef = useRef(0);
  const streamControllerRef = useRef<AbortController | null>(null);

  const supportsStreaming = typeof ReadableStream !== 'undefined';

  /**
   * Emits verbose streaming diagnostics during development builds.
   *
   * @param args - Values forwarded to the console for inspection.
   */
  const debugStream = (...args: unknown[]) => {
    if (import.meta.env.DEV) {
      console.debug('[stream]', ...args);
    }
  };

  /**
   * Normalises incoming diagram payloads so date values are consistent and comparable.
   *
   * @param incoming - Diagram payload from the server or SSE stream.
   * @returns Diagram with a Date instance for `updatedAt`.
   */
  const normaliseDiagram = useCallback((incoming: Diagram): Diagram => {
    // Always normalise to Date objects so downstream comparisons behave consistently
    return {
      ...incoming,
      updatedAt: incoming.updatedAt instanceof Date ? incoming.updatedAt : new Date(incoming.updatedAt)
    };
  }, []);

  /**
   * Ensures plan timestamps are Date instances to keep UI comparisons stable.
   *
   * @param incoming - Plan payload from the server or SSE stream.
   * @returns Plan with normalised Date values.
   */
  const normalisePlan = useCallback((incoming: Plan | null | undefined): Plan | null => {
    if (!incoming) {
      return null;
    }
    return {
      ...incoming,
      createdAt: incoming.createdAt instanceof Date ? incoming.createdAt : new Date(incoming.createdAt),
      updatedAt: incoming.updatedAt instanceof Date ? incoming.updatedAt : new Date(incoming.updatedAt),
      steps: incoming.steps.map((step) => ({
        ...step,
        updatedAt: step.updatedAt instanceof Date ? step.updatedAt : new Date(step.updatedAt)
      }))
    };
  }, []);

  /**
   * Converts template metadata into Date-backed objects so comparisons remain stable.
   *
   * @param entries - Template array from the server or SSE stream.
   * @returns Array of templates with normalised timestamps.
   */
  const normaliseTemplates = useCallback(
    (entries: CloudFormationTemplateFile[] | null | undefined): CloudFormationTemplateFile[] => {
      if (!entries) {
        return [];
      }
      return entries.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt instanceof Date ? entry.updatedAt : new Date(entry.updatedAt)
      }));
    },
    []
  );

  /**
   * Seeds React state after creating or loading a session from the server.
   *
   * @param nextSession - Server-issued session snapshot.
   * @param nextConfig - UI configuration payload.
   */
  const applyBootstrap = useCallback(({ session: nextSession, config: nextConfig }: BootstrapPayload) => {
    const normalisedPlan = normalisePlan(nextSession.plan ?? null);
    const normalisedTemplates = normaliseTemplates(nextSession.cloudFormationFiles);
    setSession({
      ...nextSession,
      plan: normalisedPlan,
      cloudFormationFiles: normalisedTemplates
    });
    setDiagram(nextSession.diagram);
    setConfig(nextConfig);
    setTraces([]);
  }, [normalisePlan, normaliseTemplates]);

  /**
   * Replaces the current session snapshot with one sourced from an imported archive.
   *
   * @param file - ZIP archive previously exported from the assistant UI.
   */
  const importArchive = useCallback(
    async (file: File) => {
      setImporting(true);
      setError(null);
      try {
        const envelope = await importSessionArchive(file);
        applyBootstrap(envelope);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Import failed. Please try again.';
        setError(message);
        throw cause;
      } finally {
        setImporting(false);
      }
    },
    [applyBootstrap]
  );

  useEffect(() => {
    if (bootstrapped.current) {
      return;
    }
    bootstrapped.current = true;
    createSession()
      .then(applyBootstrap)
      .catch((cause: Error) => {
        setError(cause.message);
      })
      .finally(() => setLoading(false));
  }, [applyBootstrap]);

  useEffect(() => () => {
    streamControllerRef.current?.abort();
  }, []);

  /**
   * Submits a user prompt to the backend, handling both streaming and blocking flows.
   *
   * @param prompt - User-entered message.
   * @returns Promise resolving once the turn completes.
   */
  const sendPrompt = useCallback(
    async (prompt: string) => {
      if (!session || !diagram) {
        setError('Session is not ready.');
        return;
      }

      setSending(true);
      setError(null);

      const baseHistoryLength = session.history.length;
      const userMessage = { role: 'user' as const, content: prompt };
      setSession((prev) => {
        if (!prev) {
          return prev;
        }
        const updatedHistory = [...prev.history, userMessage];
        return { ...prev, history: updatedHistory };
      });

      const traceId =
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `trace-${Date.now()}-${traceCounterRef.current}`;
      traceCounterRef.current += 1;
      const createdAt = new Date().toISOString();

      // Adds a new timeline entry that will capture streamed reasoning/tool updates for the turn.
      /**
       * Adds a new timeline entry that will capture streamed reasoning/tool updates for the turn.
       *
       * @param anchorIndex - Timeline position anchoring the trace relative to the transcript.
       * @returns Nothing; updates internal trace state.
       */
      const initialiseTrace = (anchorIndex: number) =>
        setTraces((previous) => [
          ...previous,
          {
            id: traceId,
            anchorIndex,
            placement: 'pre_message',
            entries: [],
            createdAt,
            hasError: false,
            completed: false
          }
        ]);

      try {
        const requestBody = {
          sessionId: session.id,
          prompt,
          userDiagram: diagram
        };

        const initialAnchorIndex = baseHistoryLength;

        if (supportsStreaming) {
          initialiseTrace(initialAnchorIndex);
          streamControllerRef.current?.abort();
          const controller = new AbortController();
          streamControllerRef.current = controller;

          const turnEntries: TraceEntry[] = [];
          const traceEntriesById = new Map<string, TraceEntry[]>();
          const traceErrorById = new Map<string, boolean>();
          let hasError = false;
          let activeTraceId: string | null = traceId;
          /**
           * Remembers the most recently touched trace so we can recover when the
           * streaming callbacks clear `activeTraceId` before `assistant_message_started` fires.
           */
          let latestTraceId: string | null = traceId;
          const messageIndexById = new Map<string, number>();
          let lastAssistantIndex: number | null = null;

          traceEntriesById.set(traceId, []);
          traceErrorById.set(traceId, false);

          /**
           * Ensures there is an active trace collecting streamed entries for the current anchor index.
           *
           * @param anchorIndex - Transcript index used to anchor the trace.
           * @returns Identifier for the active trace.
           */
          const ensureActiveTrace = (anchorIndex: number) => {
            if (activeTraceId) {
              latestTraceId = activeTraceId;
              debugStream('reuse-trace', { traceId: activeTraceId, anchorIndex });
              return activeTraceId;
            }
            const newId = `${traceId}-segment-${traceEntriesById.size}`;
            const segmentCreatedAt = new Date().toISOString();
            traceEntriesById.set(newId, []);
            traceErrorById.set(newId, false);
            activeTraceId = newId;
            latestTraceId = newId;
            debugStream('create-trace', { traceId: newId, anchorIndex });
            setTraces((previous) => [
              ...previous,
              {
                id: newId,
                anchorIndex,
                placement: 'pre_message',
                entries: [],
                createdAt: segmentCreatedAt,
                hasError: false,
                completed: false
              }
            ]);
            return newId;
          };

          /**
           * Marks the appropriate trace as complete once an assistant message finishes streaming.
           *
           * @param messageId - Identifier emitted by the SSE event for the message.
           * @param messageIndex - Index of the assistant message within the transcript.
           * @returns Nothing; updates trace state in place.
           */
          const markTraceCompleteForMessage = (messageId: string, messageIndex: number) => {
            const targetTraceId = resolveTraceCompletionTarget(
              activeTraceId,
              latestTraceId,
              traceEntriesById.keys()
            );
            if (!targetTraceId) {
              debugStream('complete-trace:skipped', {
                messageId,
                messageIndex,
                reason: 'missing-trace-id',
                activeTraceId,
                latestTraceId
              });
              return;
            }
            const entriesForTrace = traceEntriesById.get(targetTraceId) ?? [];
            const traceHasError = traceErrorById.get(targetTraceId) ?? false;
            debugStream('complete-trace', {
              traceId: targetTraceId,
              messageId,
              messageIndex,
              entries: entriesForTrace.length
            });
            setTraces((previous) =>
              previous.map((trace) =>
                trace.id === targetTraceId
                  ? {
                      ...trace,
                      entries: [...entriesForTrace],
                      hasError: trace.hasError || traceHasError || hasError,
                      anchorIndex: messageIndex,
                      placement: 'post_message',
                      completed: true,
                      messageId
                    }
                  : trace
              )
            );
            if (activeTraceId === targetTraceId) {
              activeTraceId = null;
            }
            latestTraceId = targetTraceId;
          };

          await streamChat(
            requestBody,
            {
              onTrace: (entry) => {
                debugStream('trace', {
                  entry,
                  lastAssistantIndex,
                  activeTraceId,
                  initialAnchorIndex
                });
                turnEntries.push(entry);
                if (entry.type === 'tool' && entry.phase === 'result' && entry.status === 'error') {
                  hasError = true;
                }
                const anchor = lastAssistantIndex ?? initialAnchorIndex;
                const targetTraceId = ensureActiveTrace(anchor);
                const existing = traceEntriesById.get(targetTraceId) ?? [];
                const nextEntries = [...existing, entry];
                traceEntriesById.set(targetTraceId, nextEntries);
                if (entry.type === 'tool' && entry.phase === 'result' && entry.status === 'error') {
                  traceErrorById.set(targetTraceId, true);
                }
                setTraces((previous) =>
                  previous.map((trace) =>
                    trace.id === targetTraceId
                      ? {
                          ...trace,
                          entries: nextEntries,
                          hasError: trace.hasError || traceErrorById.get(targetTraceId) || false
                        }
                      : trace
                  )
                );
              },
              onDiagram: (nextDiagram) => {
                const normalised = normaliseDiagram(nextDiagram);
                setDiagram(normalised);
                setSession((prev) => (prev ? { ...prev, diagram: normalised } : prev));
              },
              onTemplates: (files) => {
                const normalised = normaliseTemplates(files as CloudFormationTemplateFile[]);
                setSession((prev) => (prev ? { ...prev, cloudFormationFiles: normalised } : prev));
              },
              onPlan: (plan) => {
                const normalised = normalisePlan(plan);
                setSession((prev) => (prev ? { ...prev, plan: normalised } : prev));
              },
              onAssistantMessageStarted: ({ messageId }) => {
                setSession((prev) => {
                  if (!prev) {
                    return prev;
                  }
                  const updatedHistory = [...prev.history, { role: 'assistant' as const, content: '' }];
                  const messageIndex = updatedHistory.length - 1;
                  messageIndexById.set(messageId, messageIndex);
                  lastAssistantIndex = messageIndex;
                  debugStream('assistant-start', {
                    messageId,
                    messageIndex,
                    activeTraceId,
                    anchor: messageIndex
                  });
                  markTraceCompleteForMessage(messageId, messageIndex);
                  return { ...prev, history: updatedHistory };
                });
              },
              onAssistantMessageDelta: ({ messageId, delta }) => {
                if (!delta) {
                  return;
                }
                const messageIndex = messageIndexById.get(messageId);
                if (messageIndex === undefined) {
                  debugStream('assistant-delta:missing-index', { messageId, deltaLength: delta.length });
                  return;
                }
                setSession((prev) => {
                  if (!prev) {
                    return prev;
                  }
                  const updatedHistory = [...prev.history];
                  const target = updatedHistory[messageIndex];
                  if (!target) {
                    debugStream('assistant-delta:missing-target', { messageId, messageIndex });
                    return prev;
                  }
                  const content = `${target.content ?? ''}${delta}`;
                  updatedHistory[messageIndex] = { ...target, content };
                  return { ...prev, history: updatedHistory };
                });
              },
              onAssistantMessageDone: ({ messageId, text }) => {
                if (!text) {
                  return;
                }
                const messageIndex = messageIndexById.get(messageId);
                if (messageIndex === undefined) {
                  debugStream('assistant-done:missing-index', { messageId });
                  return;
                }
                setSession((prev) => {
                  if (!prev) {
                    return prev;
                  }
                  const updatedHistory = [...prev.history];
                  const target = updatedHistory[messageIndex];
                  if (!target) {
                    debugStream('assistant-done:missing-target', { messageId, messageIndex });
                    return prev;
                  }
                  debugStream('assistant-done', { messageId, messageIndex, length: text.length });
                  updatedHistory[messageIndex] = { ...target, content: text };
                  return { ...prev, history: updatedHistory };
                });
              },
              onFinal: (response) => {
                const finalTrace = response.trace && response.trace.length > 0 ? response.trace : turnEntries;
                const finalHasError = finalTrace.some(
                  (entry) => entry.type === 'tool' && entry.phase === 'result' && entry.status === 'error'
                );
                const normalisedDiagram = normaliseDiagram(response.session.diagram);
                const normalisedTemplates = normaliseTemplates(response.session.cloudFormationFiles ?? []);
                setDiagram(normalisedDiagram);
                const normalisedPlan = normalisePlan(response.session.plan ?? null);
                setSession({
                  ...response.session,
                  diagram: normalisedDiagram,
                  plan: normalisedPlan,
                  cloudFormationFiles: normalisedTemplates
                });
                const finalAnchor = Math.max(response.session.history.length - 1, 0);
                const closingActiveTraceId = activeTraceId;
                setTraces((previous) =>
                  previous.map((trace) => {
                    const entriesForTrace = traceEntriesById.get(trace.id) ?? trace.entries;
                    const traceHasError = traceErrorById.get(trace.id) ?? trace.hasError;
                    const isActive = trace.id === closingActiveTraceId;
                    return {
                      ...trace,
                      entries: entriesForTrace.length > 0 ? entriesForTrace : finalTrace,
                      hasError: traceHasError || trace.hasError || finalHasError || hasError,
                      completed: true,
                      anchorIndex: isActive ? lastAssistantIndex ?? finalAnchor : trace.anchorIndex,
                      placement:
                        isActive && lastAssistantIndex !== null ? 'pre_message' : trace.placement
                    };
                  })
                );
                if (closingActiveTraceId) {
                  latestTraceId = closingActiveTraceId;
                }
                activeTraceId = null;
              },
              onError: (message) => {
                hasError = true;
                setError(message);
                if (activeTraceId) {
                  traceErrorById.set(activeTraceId, true);
                  setTraces((previous) =>
                    previous.map((trace) => (trace.id === activeTraceId ? { ...trace, hasError: true } : trace))
                  );
                }
              }
            },
            controller.signal
          );
          if (activeTraceId) {
            const entriesForTrace = traceEntriesById.get(activeTraceId) ?? [];
            const traceHasError = traceErrorById.get(activeTraceId) ?? false;
            setTraces((previous) =>
              previous.map((trace) =>
                trace.id === activeTraceId
                  ? {
                      ...trace,
                      entries: entriesForTrace,
                      hasError: trace.hasError || traceHasError || hasError,
                      completed: true
                    }
                  : trace
              )
            );
            latestTraceId = activeTraceId;
            activeTraceId = null;
          }
          streamControllerRef.current = null;
        } else {
          const response = await sendChat(requestBody);
          const turnCreatedAt =
            response.trace?.find((entry) => entry.timestamp)?.timestamp ?? new Date().toISOString();
          const hasError = response.trace?.some(
            (entry) => entry.type === 'tool' && entry.phase === 'result' && entry.status === 'error'
          );
          const normalisedDiagram = normaliseDiagram(response.session.diagram);
          const normalisedTemplates = normaliseTemplates(response.session.cloudFormationFiles ?? []);
          setDiagram(normalisedDiagram);
          setSession({
            ...response.session,
            diagram: normalisedDiagram,
            cloudFormationFiles: normalisedTemplates
          });
          if (response.trace && response.trace.length > 0) {
            setTraces((previous) => [
              ...previous,
              {
                id: traceId,
                anchorIndex: Math.max(response.session.history.length - 1, 0),
                placement: 'post_message',
                entries: response.trace,
                createdAt: turnCreatedAt,
                hasError: Boolean(hasError),
                completed: true
              }
            ]);
          }
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Unknown error');
      } finally {
        setSending(false);
        if (streamControllerRef.current) {
          streamControllerRef.current = null;
        }
      }
    },
    [session, diagram, supportsStreaming, normaliseDiagram, normalisePlan, normaliseTemplates]
  );

  /**
   * Allows external components (e.g., Draw.io embed) to push diagram updates into session state.
   *
   * @param next - Diagram emitted by the editor.
   * @returns Nothing; the hook state is updated in-place.
   */
  const applyDiagram = useCallback((next: Diagram) => {
    setDiagram(next);
  }, []);

  return {
    session,
    diagram,
    config,
    loading,
    sending,
    importing,
    error,
    sendPrompt,
    applyDiagram,
    importArchive,
    traces
  };
};
