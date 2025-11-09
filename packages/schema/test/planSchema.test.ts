// packages/schema/test/planSchema.test.ts
// Validates plan schema helpers ensure structured plans and updates remain consistent.
import { describe, expect, it } from 'vitest';
import { planSchema, planMutationInputSchema } from '../src/index.js';

const samplePlan = planSchema.parse({
  id: 'plan-1',
  createdAt: new Date(),
  updatedAt: new Date(),
  steps: [
    {
      id: 'step-1',
      description: 'Review files',
      status: 'pending',
      updatedAt: new Date()
    },
    {
      id: 'step-2',
      description: 'Implement changes',
      status: 'in_progress',
      updatedAt: new Date(),
      notes: 'Working on it'
    }
  ]
});

describe('plan schemas', () => {
  it('accepts valid plan structures', () => {
    expect(samplePlan.steps).toHaveLength(2);
  });

  it('accepts plan replacement payloads', () => {
    const parsed = planMutationInputSchema.parse({
      entries: [
        { description: 'Read codebase', status: 'pending', notes: null },
        { description: 'Draft tests', status: 'in_progress', notes: 'Halfway' }
      ]
    });
    expect(parsed.entries).toHaveLength(2);
  });

  it('rejects empty entries', () => {
    expect(() => planMutationInputSchema.parse({ entries: [] })).toThrow();
  });
});
