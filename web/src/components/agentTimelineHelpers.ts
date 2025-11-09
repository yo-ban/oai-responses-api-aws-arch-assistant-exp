// web/src/components/agentTimelineHelpers.ts
// Hosts non-component AgentTimeline helpers so the main component file complies with fast-refresh linting rules.

/**
 * Determines whether the timeline should render based on entry availability and completion state.
 *
 * @param entryCount - Number of trace entries collected for the turn.
 * @param completed - Whether the turn has finished streaming.
 * @returns True when the timeline should render, otherwise false.
 */
export const shouldRenderTimeline = (entryCount: number, completed?: boolean): boolean => {
  return entryCount > 0 || !(completed ?? false);
};

/**
 * Determines whether the placeholder shell should appear while waiting for the
 * first streamed trace entry.
 *
 * @param entryCount - Number of trace entries collected for the turn.
 * @param completed - Whether the turn has finished streaming.
 * @returns True when the placeholder should render, otherwise false.
 */
export const shouldShowTimelinePlaceholder = (entryCount: number, completed?: boolean): boolean => {
  return entryCount === 0 && !(completed ?? false);
};
