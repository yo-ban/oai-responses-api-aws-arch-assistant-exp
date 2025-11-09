// web/src/hooks/traceSelectors.test.ts
// Verifies trace selection helpers tolerate missing active trace identifiers during streaming.
import { describe, expect, it } from 'vitest';
import { resolveTraceCompletionTarget } from './traceSelectors.js';

describe('resolveTraceCompletionTarget', () => {
  it('falls back to the latest trace when the active trace has already been cleared', () => {
    const traces = new Map<string, null>();
    traces.set('primary', null);
    const resolved = resolveTraceCompletionTarget(null, 'primary', traces.keys());
    expect(resolved).toBe('primary');
  });

  it('returns null when neither active nor latest traces exist', () => {
    const traces = new Map<string, null>();
    const resolved = resolveTraceCompletionTarget(null, 'missing', traces.keys());
    expect(resolved).toBeNull();
  });
});
