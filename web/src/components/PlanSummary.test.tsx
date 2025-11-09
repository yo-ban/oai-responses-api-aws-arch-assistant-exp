// web/src/components/PlanSummary.test.tsx
// Validates PlanSummary helpers so UI tweaks remain consistent without rendering React trees.
import { describe, expect, it } from 'vitest';
import type { Plan } from '@openarch/schema';
import { formatPlanMeta } from './planSummaryMeta.js';

const buildPlan = (steps: Plan['steps']): Plan => ({
  id: 'plan',
  createdAt: new Date('2025-01-01T00:00:00Z'),
  updatedAt: new Date('2025-01-01T00:00:00Z'),
  steps
});

describe('formatPlanMeta', () => {
  it('shows singular label for one step', () => {
    const plan = buildPlan([
      {
        id: 'step-1',
        status: 'pending',
        description: 'Do something',
        updatedAt: new Date('2025-01-01T00:00:00Z')
      }
    ]);
    expect(formatPlanMeta(plan)).toBe('1 step');
  });

  it('includes completion count when any steps are done', () => {
    const plan = buildPlan([
      {
        id: 'step-1',
        status: 'completed',
        description: 'First',
        notes: 'finished',
        updatedAt: new Date('2025-01-02T00:00:00Z')
      },
      {
        id: 'step-2',
        status: 'in_progress',
        description: 'Second',
        updatedAt: new Date('2025-01-03T00:00:00Z')
      }
    ]);
    expect(formatPlanMeta(plan)).toBe('2 steps · 1 done');
  });

  it('handles an empty plan gracefully', () => {
    const plan = buildPlan([]);
    expect(formatPlanMeta(plan)).toBe('0 steps');
  });
});
