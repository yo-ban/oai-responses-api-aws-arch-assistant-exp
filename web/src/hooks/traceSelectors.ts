// web/src/hooks/traceSelectors.ts
// Supplies trace selection helpers so streaming callbacks can gracefully recover from out-of-order events.

/**
 * Chooses the trace identifier that should be marked complete when an assistant message begins.
 * Falls back to the most recently touched trace if the actively streaming trace was cleared earlier.
 *
 * @param activeTraceId - Identifier for the trace that is currently streaming, if available.
 * @param latestTraceId - Identifier for the most recently created or reused trace during the turn.
 * @param knownTraceIds - Iterable of trace identifiers that have been registered for the turn.
 * @returns The trace identifier to complete, or `null` when none can be resolved.
 */
export const resolveTraceCompletionTarget = (
  activeTraceId: string | null,
  latestTraceId: string | null,
  knownTraceIds: Iterable<string>
): string | null => {
  if (activeTraceId && traceExists(knownTraceIds, activeTraceId)) {
    return activeTraceId;
  }
  if (latestTraceId && traceExists(knownTraceIds, latestTraceId)) {
    return latestTraceId;
  }
  return null;
};

/**
 * Checks whether the provided trace identifier exists within the iterable collection.
 *
 * @param candidates - Iterable list of trace identifiers for the current turn.
 * @param target - Identifier to validate.
 * @returns True when the trace exists, otherwise false.
 */
const traceExists = (candidates: Iterable<string>, target: string): boolean => {
  for (const candidate of candidates) {
    if (candidate === target) {
      return true;
    }
  }
  return false;
};

export type ResolveTraceCompletionTarget = typeof resolveTraceCompletionTarget;
