// server/src/services/openaiAgent/plan.ts
// Provides helper functions for constructing and mutating session plans exposed through agent tools.
import { randomUUID } from 'node:crypto';
import type { Plan, PlanStep, PlanMutationInput } from '@openarch/schema';

/**
 * Returns a fresh timestamp so all plan mutations share a consistent clock source.
 *
 * @returns Current date-time used for plan bookkeeping.
 */
const now = () => new Date();

/**
 * Transforms raw plan mutation entries into persisted steps with identifiers and timestamps.
 *
 * @param entries - Authoritative plan step definitions supplied by the agent.
 * @param timestamp - Timestamp applied to every generated step.
 * @returns Array of normalised plan steps.
 */
const buildSteps = (entries: PlanMutationInput['entries'], timestamp: Date): PlanStep[] =>
  entries.map((entry) => ({
    id: randomUUID(),
    description: entry.description,
    status: entry.status,
    notes: entry.notes && entry.notes.trim().length > 0 ? entry.notes : undefined,
    updatedAt: timestamp
  }));

/**
 * Builds a plan snapshot from tool-provided entries, creating the plan on first use or replacing existing steps.
 *
 * @param current - Existing plan for the session, if one has been created.
 * @param entries - New plan steps submitted by the agent.
 * @returns Plan object ready to persist in the session state.
 */
export const buildPlanFromEntries = (
  current: Plan | null | undefined,
  entries: PlanMutationInput['entries']
): Plan => {
  const timestamp = now();
  const steps = buildSteps(entries, timestamp);
  const base = current ?? {
    id: randomUUID(),
    createdAt: timestamp,
    updatedAt: timestamp,
    steps: [] as PlanStep[]
  };

  return {
    ...base,
    updatedAt: timestamp,
    steps
  };
};

type PlanTelemetryStep = {
  id: string;
  status: PlanStep['status'];
  description: string;
  notes?: string;
};

/**
 * Reduces the current plan into log-friendly metadata so operator logs surface useful context without noise.
 *
 * @param plan - Current plan snapshot (may be null when no plan exists).
 * @returns Lightweight summary including step statuses and short note previews.
 */
export const summarisePlanForTelemetry = (plan: Plan | null | undefined) => {
  if (!plan) {
    return {
      planId: null,
      stepCount: 0,
      steps: [] as PlanTelemetryStep[]
    };
  }

  const steps: PlanTelemetryStep[] = plan.steps.map((step) => {
    const trimmedNotes = step.notes?.trim();
    const preview = trimmedNotes && trimmedNotes.length > 120 ? `${trimmedNotes.slice(0, 117)}…` : trimmedNotes;
    return {
      id: step.id,
      status: step.status,
      description: step.description,
      notes: preview && preview.length > 0 ? preview : undefined
    };
  });

  return {
    planId: plan.id,
    stepCount: plan.steps.length,
    steps
  };
};
