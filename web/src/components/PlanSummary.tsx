// web/src/components/PlanSummary.tsx
// Renders a compact, collapsible view of the agent's current execution plan.
import { useEffect, useMemo, useState } from 'react';
import type { Plan } from '@openarch/schema';
import { formatPlanMeta } from './planSummaryMeta.js';

export type PlanSummaryProps = {
  plan: Plan;
  /**
   * Controls the initial expanded state when the component owns its own toggle state.
   */
  initiallyOpen?: boolean;
  /**
   * When provided, forces the summary to render in the supplied open state and prevents user toggling.
   */
  forceOpen?: boolean;
};

const statusLabel = {
  pending: 'Pending',
  in_progress: 'In progress',
  completed: 'Completed'
} as const;

/**
 * Presents the current plan steps in a lightweight list so reviewers can track progress without leaving the chat.
 *
 * @param plan - Current plan snapshot returned by the server.
 * @param initiallyOpen - Sets the default expanded state when uncontrolled.
 * @param forceOpen - When defined, renders the summary in a controlled, always-open mode.
 * @returns Collapsible details element with plan metadata.
 */
export const PlanSummary = ({ plan, initiallyOpen = false, forceOpen }: PlanSummaryProps) => {
  const isControlled = typeof forceOpen === 'boolean';
  const [open, setOpen] = useState<boolean>(forceOpen ?? initiallyOpen);

  useEffect(() => {
    if (isControlled) {
      setOpen(forceOpen ?? false);
    }
  }, [forceOpen, isControlled]);

  useEffect(() => {
    if (!isControlled) {
      setOpen(initiallyOpen);
    }
  }, [initiallyOpen, isControlled, plan.updatedAt]);

  const metaLabel = useMemo(() => formatPlanMeta(plan), [plan]);

  return (
    <details
      className="plan-summary"
      open={open}
      onToggle={(event) => {
        if (isControlled) {
          event.preventDefault();
          event.currentTarget.open = forceOpen ?? false;
          return;
        }
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="plan-summary__summary">
        <div className="plan-summary__summary-left">
          <span className="plan-summary__title">Plan</span>
          <span className="plan-summary__meta">{metaLabel}</span>
        </div>
        <span className="plan-summary__toggle" aria-hidden>
          {open ? 'Collapse' : 'Expand'}
        </span>
      </summary>
      <ol className="plan-summary__list">
        {plan.steps.length === 0 ? (
          <li className="plan-summary__item">No steps defined yet.</li>
        ) : (
          plan.steps.map((step) => (
            <li key={step.id} className="plan-summary__item">
              <span className={`plan-summary__status plan-summary__status--${step.status}`}>
                {statusLabel[step.status]}
              </span>
              <span className="plan-summary__description">{step.description}</span>
              {step.notes ? <span className="plan-summary__notes">{step.notes}</span> : null}
            </li>
          ))
        )}
      </ol>
    </details>
  );
};
