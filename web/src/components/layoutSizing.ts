// web/src/components/layoutSizing.ts
// Houses layout sizing helpers so chat/diagram panes can clamp widths consistently.

export const MIN_SIDEBAR_WIDTH_REM = 26;
export const MAX_SIDEBAR_WIDTH_REM = 52;

/**
 * Constrains the sidebar width to the configured rem boundaries.
 *
 * @param value - Requested sidebar width in rem units.
 * @returns Width clamped between the minimum and maximum bounds.
 */
export const clampSidebarWidthRem = (value: number): number => {
  if (!Number.isFinite(value)) {
    return value === Number.POSITIVE_INFINITY ? MAX_SIDEBAR_WIDTH_REM : MIN_SIDEBAR_WIDTH_REM;
  }
  if (value < MIN_SIDEBAR_WIDTH_REM) {
    return MIN_SIDEBAR_WIDTH_REM;
  }
  if (value > MAX_SIDEBAR_WIDTH_REM) {
    return MAX_SIDEBAR_WIDTH_REM;
  }
  return value;
};
