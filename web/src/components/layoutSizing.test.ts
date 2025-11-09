// web/src/components/layoutSizing.test.ts
// Ensures the sidebar sizing helpers clamp widths safely.
import { describe, expect, it } from 'vitest';
import { MAX_SIDEBAR_WIDTH_REM, MIN_SIDEBAR_WIDTH_REM, clampSidebarWidthRem } from './layoutSizing.js';

describe('clampSidebarWidthRem', () => {
  it('returns the value when within bounds', () => {
    expect(clampSidebarWidthRem(26)).toBe(26);
    expect(clampSidebarWidthRem(48)).toBe(48);
  });

  it('floors values below the minimum', () => {
    expect(clampSidebarWidthRem(MIN_SIDEBAR_WIDTH_REM - 5)).toBe(MIN_SIDEBAR_WIDTH_REM);
  });

  it('caps values above the maximum', () => {
    expect(clampSidebarWidthRem(MAX_SIDEBAR_WIDTH_REM + 2)).toBe(MAX_SIDEBAR_WIDTH_REM);
  });

  it('handles non-finite values defensively', () => {
    expect(clampSidebarWidthRem(Number.NaN)).toBe(MIN_SIDEBAR_WIDTH_REM);
    expect(clampSidebarWidthRem(Number.POSITIVE_INFINITY)).toBe(MAX_SIDEBAR_WIDTH_REM);
    expect(clampSidebarWidthRem(Number.NEGATIVE_INFINITY)).toBe(MIN_SIDEBAR_WIDTH_REM);
  });
});
