// web/src/components/ChatPanel.tsx
// Renders conversation history and a prompt form so users can iterate on the architecture plan.
import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AssistantText, UiConfig, Plan } from '@openarch/schema';
import { splitMessageLines } from './chatFormatting.js';
import { AgentTimeline } from './AgentTimeline.js';
import type { AgentTurnTrace } from '../hooks/useSession.js';
import { PlanSummary } from './PlanSummary.js';

export type ChatPanelProps = {
  history: AssistantText[];
  sending: boolean;
  error: string | null;
  onSend: (prompt: string) => Promise<void>;
  config: UiConfig | null;
  traces: AgentTurnTrace[];
  plan: Plan | null;
};

/**
 * Converts schema roles into the labels shown in the chat transcript.
 *
 * @param role - Message role from session history.
 * @returns Human-friendly role label.
 */
const roleLabel = (role: AssistantText['role']) => {
  switch (role) {
    case 'assistant':
      return 'Assistant';
    case 'user':
      return 'You';
    default:
      return role;
  }
};

/**
 * Presents conversational history, the agent activity timeline, and the prompt form.
 *
 * @param history - Full assistant/user message history.
 * @param sending - Whether a request is currently in flight.
 * @param error - Server- or client-side error message.
 * @param onSend - Callback to submit a new prompt.
 * @param config - UI model configuration to display.
 * @param traces - Timeline entries per agent turn.
 */
export const ChatPanel = ({ history, sending, error, onSend, config, traces, plan }: ChatPanelProps) => {
  const [prompt, setPrompt] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const [isPlanOpen, setIsPlanOpen] = useState(false);

  const tracesBefore = new Map<number, AgentTurnTrace[]>();
  const tracesAfter = new Map<number, AgentTurnTrace[]>();
  traces.forEach((trace) => {
    const rawPlacement = trace.placement as 'pre_message' | 'post_message' | undefined;
    const normalisedPlacement = rawPlacement ?? 'pre_message';
    const effectivePlacement = trace.messageId ? 'post_message' : normalisedPlacement;
    const bucket = effectivePlacement === 'post_message' ? tracesBefore : tracesAfter;
    const existing = bucket.get(trace.anchorIndex) ?? [];
    existing.push({ ...trace, placement: effectivePlacement });
    bucket.set(trace.anchorIndex, existing);
  });

  /**
   * Handles the chat form submission and forwards prompts to the session hook.
   *
   * @param event - Form submission event for the prompt textarea.
   */
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      setLocalError('Enter a prompt to continue.');
      return;
    }
    setLocalError(null);
    await onSend(trimmed);
    setPrompt('');
  };

  useEffect(() => {
    const node = historyRef.current;
    if (!node) {
      return;
    }
    requestAnimationFrame(() => {
      node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    });
  }, [history, traces, sending]);

  useEffect(() => {
    if (!plan) {
      setIsPlanOpen(false);
    }
  }, [plan]);

  return (
    <section className="chat-panel">
      <div className="chat-panel__statusline">
        <span className="chat-panel__title">Chat</span>
        {plan ? (
          <button
            type="button"
            className="chat-panel__plan-toggle"
            onClick={() => setIsPlanOpen((previous) => !previous)}
            aria-expanded={isPlanOpen}
          >
            {isPlanOpen ? 'Hide plan' : 'View plan'}
          </button>
        ) : null}
      </div>
      {plan && isPlanOpen ? (
        <div className="chat-panel__plan-overlay" role="complementary" aria-label="Plan overview">
          <PlanSummary plan={plan} initiallyOpen />
        </div>
      ) : null}
      <div className="chat-panel__history" ref={historyRef}>
        {history.length === 0 && <p className="chat-panel__placeholder">No messages yet. Ask for the first architecture draft.</p>}
        {history.map((entry, index) => {
          const before = tracesBefore.get(index) ?? [];
          const after = tracesAfter.get(index) ?? [];
          const content = typeof entry.content === 'string' ? entry.content : '';
          const lines = splitMessageLines(content);
          return (
            <Fragment key={`${entry.role}-${index}`}>
              {before.map((trace) => (
                <AgentTimeline
                  key={`trace-${trace.id}-before`}
                  entries={trace.entries}
                  createdAt={trace.createdAt}
                  hasError={trace.hasError}
                  completed={trace.completed}
                  showProgress={false}
                  placement={trace.placement ?? 'post_message'}
                />
              ))}
              <article className={`chat-panel__message chat-panel__message--${entry.role}`}>
                <strong>{roleLabel(entry.role)}</strong>
                <p className="chat-panel__message-content">
                  {lines.map((line, lineIndex) => (
                    <Fragment key={`line-${lineIndex}`}>
                      {line.length > 0 ? line : String.fromCharCode(160)}
                      {lineIndex < lines.length - 1 ? <br /> : null}
                    </Fragment>
                  ))}
                </p>
              </article>
              {after.map((trace) => (
                <AgentTimeline
                  key={`trace-${trace.id}-after`}
                  entries={trace.entries}
                  createdAt={trace.createdAt}
                  hasError={trace.hasError}
                  completed={trace.completed}
                  showProgress={!trace.completed}
                  placement={trace.placement ?? 'pre_message'}
                />
              ))}
            </Fragment>
          );
        })}
      </div>
      <form className="chat-panel__form" onSubmit={submit}>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Describe the desired architecture change"
          disabled={sending}
        />
        {(localError || error) && <p className="chat-panel__error">{localError ?? error}</p>}
        <div className="chat-panel__form-actions">
          {config && (
            <div className="chat-panel__form-config" aria-live="polite">
              <span className="chat-panel__config-label">Model</span>
              <span className="chat-panel__config-value">
                {config.model}
                {config.temperatureSupported && typeof config.temperature === 'number'
                  ? ` · temp ${config.temperature}`
                  : ''}
              </span>
              {!config.temperatureSupported && (
                <span className="chat-panel__config-note">No temperature control</span>
              )}
            </div>
          )}
          <button type="submit" disabled={sending}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>
    </section>
  );
};
