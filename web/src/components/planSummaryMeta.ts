// web/src/components/planSummaryMeta.ts
// Provides PlanSummary utility helpers so lint rules can treat the component file as a pure React module.
import type { Plan } from '@openarch/schema';

/**
 * Formats metadata describing total plan steps and completed count for display.
 *
 * @param plan - Current plan snapshot returned by the server.
 * @returns Human-readable label (e.g., "3 steps · 1 done").
 */
export const formatPlanMeta = (plan: Plan): string => {
  const { length } = plan.steps;
  const completed = plan.steps.filter((step) => step.status === 'completed').length;
  const stepLabel = length === 1 ? 'step' : 'steps';
  return completed ? `${length} ${stepLabel} · ${completed} done` : `${length} ${stepLabel}`;
};
