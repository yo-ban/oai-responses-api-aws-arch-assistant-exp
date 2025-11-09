// web/src/components/AgentTimeline.test.tsx
// Exercises timeline helpers so regression fixes remain covered without running a DOM renderer.
import { describe, expect, it } from 'vitest';
import { shouldRenderTimeline, shouldShowTimelinePlaceholder } from './agentTimelineHelpers.js';

describe('shouldRenderTimeline', () => {
  it('returns false once a turn is completed with no entries to show', () => {
    expect(shouldRenderTimeline(0, true)).toBe(false);
  });

  it('keeps rendering while the turn is streaming, even without entries yet', () => {
    expect(shouldRenderTimeline(0, false)).toBe(true);
  });

  it('renders whenever entries exist, regardless of completion status', () => {
    expect(shouldRenderTimeline(2, true)).toBe(true);
  });
});

describe('shouldShowTimelinePlaceholder', () => {
  it('returns true when waiting for the first trace entry', () => {
    expect(shouldShowTimelinePlaceholder(0, false)).toBe(true);
  });

  it('returns false once entries arrive', () => {
    expect(shouldShowTimelinePlaceholder(1, false)).toBe(false);
  });

  it('returns false after completion even without entries', () => {
    expect(shouldShowTimelinePlaceholder(0, true)).toBe(false);
  });
});
