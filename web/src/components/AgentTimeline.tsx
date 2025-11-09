// web/src/components/AgentTimeline.tsx
// Displays reasoning summaries and tool outcomes for a single agent turn.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TraceEntry } from '@openarch/schema';
import { shouldRenderTimeline, shouldShowTimelinePlaceholder } from './agentTimelineHelpers.js';

export type AgentTimelineProps = {
  entries: TraceEntry[];
  createdAt?: string;
  hasError?: boolean;
  completed?: boolean;
  showProgress?: boolean;
  placement?: 'pre_message' | 'post_message';
};

type DisplayItem =
  | {
      type: 'reasoning';
      lines: string[];
      timestamp?: string;
    }
  | {
      type: 'tool';
      name: string;
      status: 'success' | 'error' | 'pending';
      message?: string;
      hint?: string;
      errorType?: string;
      timestamp?: string;
    };

// Maps internal status codes to user-facing labels for the timeline badges.
/**
 * Maps internal status codes to user-facing labels for the timeline badges.
 *
 * @param status - Tool execution status.
 * @returns User-facing label string.
 */
const statusLabel = (status: 'success' | 'error' | 'pending') => {
  switch (status) {
    case 'success':
      return 'Completed';
    case 'error':
      return 'Error';
    default:
      return 'Pending';
  }
};

// Produces a simple human-readable duration between the first and last trace timestamps.
/**
 * Produces a simple human-readable duration between the first and last trace timestamps.
 *
 * @param entries - Trace entries emitted for a single turn.
 * @param createdAt - Optional timestamp captured when the turn started.
 * @returns Formatted duration or null when insufficient data exists.
 */
const computeDurationLabel = (entries: TraceEntry[], createdAt?: string) => {
  const timestamps: Date[] = [];
  if (createdAt) {
    const start = new Date(createdAt);
    if (!Number.isNaN(start.getTime())) {
      timestamps.push(start);
    }
  }
  for (const entry of entries) {
    if (entry.timestamp) {
      const parsed = new Date(entry.timestamp);
      if (!Number.isNaN(parsed.getTime())) {
        timestamps.push(parsed);
      }
    }
  }
  if (timestamps.length < 2) {
    return null;
  }
  const sorted = timestamps.sort((a, b) => a.getTime() - b.getTime());
  const durationMs = sorted.at(-1)!.getTime() - sorted[0]!.getTime();
  const seconds = Math.round(durationMs / 1000);
  if (seconds <= 0) {
    return null;
  }
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${hours}h ${mins}m`;
  }
  return remaining ? `${minutes}m ${remaining}s` : `${minutes}m`;
};

/**
 * Renders reasoning summaries and tool outcomes for a single agent turn.
 *
 * @param entries - Trace entries to render.
 * @param createdAt - Timestamp when the turn began.
 * @param hasError - Whether any tool call failed.
 * @param completed - Whether the turn has finished streaming.
 * @param showProgress - Whether to show the in-progress spinner when the turn is unfinished.
 */
export const AgentTimeline = ({
  entries,
  createdAt,
  hasError,
  completed,
  showProgress = true,
  placement = 'pre_message'
}: AgentTimelineProps) => {
  const displayItems = useMemo<DisplayItem[]>(() => {
    const items: DisplayItem[] = [];
    for (const entry of entries) {
      if (entry.type === 'reasoning') {
        const lines = entry.summary?.filter(Boolean) ?? [];
        if (lines.length > 0) {
          // Reasoning summaries arrive pre-split as markdown lines; keep them grouped together
          items.push({ type: 'reasoning', lines, timestamp: entry.timestamp });
        }
        continue;
      }

      if (entry.type === 'tool' && entry.phase === 'result') {
        items.push({
          type: 'tool',
          name: entry.name,
          status: entry.status,
          message: entry.message,
          hint: 'hint' in entry ? entry.hint : undefined,
          errorType: 'errorType' in entry ? entry.errorType : undefined,
          timestamp: entry.timestamp
        });
      }
    }
    return items;
  }, [entries]);

  const entryCount = displayItems.length;
  const renderTimeline = shouldRenderTimeline(entryCount, completed);
  const showPlaceholder = shouldShowTimelinePlaceholder(entryCount, completed);
  const forceClosed = placement === 'post_message' && (completed ?? false) && !(hasError ?? false);
  const defaultOpen = forceClosed
    ? false
    : (hasError ?? false) || !(completed ?? false) || displayItems.some((item) => item.type === 'tool' && item.status === 'error');
  const [open, setOpen] = useState(defaultOpen);
  const collapseHandledRef = useRef(false);

  if (import.meta.env.DEV) {
    console.debug('[timeline]', {
      placement,
      completed,
      hasError,
      entries: entries.length,
      defaultOpen,
      open,
      collapseHandled: collapseHandledRef.current,
      shouldRender: renderTimeline,
      showPlaceholder
    });
  }

  useEffect(() => {
    if (!renderTimeline) {
      collapseHandledRef.current = false;
      setOpen(false);
      return;
    }

    if (forceClosed) {
      if (!collapseHandledRef.current) {
        collapseHandledRef.current = true;
        setOpen(false);
      }
      return;
    }
    collapseHandledRef.current = false;
    setOpen(defaultOpen);
  }, [renderTimeline, forceClosed, defaultOpen]);

  if (!renderTimeline) {
    return null;
  }

  if (showPlaceholder) {
    return (
      <div className="agent-timeline agent-timeline--placeholder">
        <div className="agent-timeline__content">
          <div className="agent-timeline__block agent-timeline__progress">
            <span className="agent-timeline__spinner" aria-hidden />
            <span className="agent-timeline__progress-text">Waiting for response…</span>
          </div>
        </div>
      </div>
    );
  }

  const durationLabel = computeDurationLabel(entries, createdAt);

  return (
    <details
      className={`agent-timeline${hasError ? ' agent-timeline--error' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="agent-timeline__summary">
        <div className="agent-timeline__summary-left">
          <span className="agent-timeline__title">Agent activity</span>
          {durationLabel && <span className="agent-timeline__time">{durationLabel}</span>}
        </div>
        <span className="agent-timeline__toggle" aria-hidden>
          {open ? 'Collapse' : 'Expand'}
        </span>
      </summary>
      <div className="agent-timeline__content">
        {displayItems.map((item, index) => {
          if (item.type === 'reasoning') {
            return (
              <div className="agent-timeline__block" key={`reasoning-${index}`}>
                <p className="agent-timeline__label">Reasoning</p>
                <ul className="agent-timeline__list">
                  {item.lines.map((line, lineIndex) => (
                    <li key={`reasoning-${index}-${lineIndex}`}>{line}</li>
                  ))}
                </ul>
              </div>
            );
          }

          return (
            <div className="agent-timeline__block" key={`tool-${index}`}>
              <p className="agent-timeline__label">Tool</p>
              <div className={`agent-timeline__tool agent-timeline__tool--${item.status}`}>
                <span className="agent-timeline__tool-name">{item.name}</span>
                <span className="agent-timeline__tool-status">{statusLabel(item.status)}</span>
              </div>
              {item.message && <p className="agent-timeline__details">{item.message}</p>}
              {item.errorType && <p className="agent-timeline__details">Error type: {item.errorType}</p>}
              {item.hint && <p className="agent-timeline__details">Try: {item.hint}</p>}
            </div>
          );
        })}
        {!completed && showProgress && (
          <div className="agent-timeline__block agent-timeline__progress">
            <span className="agent-timeline__spinner" aria-hidden />
            <span className="agent-timeline__progress-text">Agent is still working…</span>
          </div>
        )}
      </div>
    </details>
  );
};
