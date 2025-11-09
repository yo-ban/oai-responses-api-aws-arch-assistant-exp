// server/test/planTools.test.ts
// Validates the lifecycle of the plan management tools exposed to the agent.
import { describe, expect, it, afterAll } from 'vitest';
import type { ResponseFunctionToolCall } from 'openai/resources/responses/responses';
import { sessionStore } from '../src/services/sessionStore.js';
import { executeToolCall } from '../src/services/openaiAgent/toolExecutor.js';
import { summarisePlanForTelemetry } from '../src/services/openaiAgent/plan.js';
import { planMutationInputSchema } from '@openarch/schema';

const toCall = (name: string, args: unknown): ResponseFunctionToolCall => ({
  type: 'function_call',
  id: `${name}-id`,
  name,
  call_id: `${name}-call`,
  arguments: JSON.stringify(args)
});

describe('plan tools', () => {
  afterAll(() => {
    sessionStore.clear();
  });

  it('creates and updates plans via a single tool', () => {
    expect(() =>
      planMutationInputSchema.parse({
        entries: [
          { description: 'Review requirements', status: 'pending', notes: null },
          { description: 'Implement changes', status: 'pending', notes: null }
        ]
      })
    ).not.toThrow();
    const baseSession = sessionStore.create();

    const createResult = executeToolCall(
      toCall('update_plan', {
        entries: [
          { description: 'Review requirements', status: 'pending', notes: null },
          { description: 'Implement changes', status: 'in_progress', notes: null }
        ]
      }),
      baseSession
    );
    expect(createResult.output).toMatchObject({ status: 'created' });
    expect(createResult.session.plan?.steps).toHaveLength(2);
    expect(createResult.session.plan?.steps[0]?.status).toBe('pending');
    expect(createResult.session.plan?.steps[1]?.status).toBe('in_progress');

    const progressResult = executeToolCall(
      toCall('update_plan', {
        entries: [
          { description: 'Review requirements', status: 'in_progress', notes: 'Investigating' },
          { description: 'Implement changes', status: 'in_progress', notes: null }
        ]
      }),
      createResult.session
    );
    expect(progressResult.output).toMatchObject({ status: 'updated' });
    expect(progressResult.session.plan?.steps[0]?.status).toBe('in_progress');
    expect(progressResult.session.plan?.steps[0]?.notes).toBe('Investigating');

    const revertResult = executeToolCall(
      toCall('update_plan', {
        entries: [
          { description: 'Review requirements', status: 'pending', notes: null },
          { description: 'Implement changes', status: 'in_progress', notes: null }
        ]
      }),
      progressResult.session
    );
    expect(revertResult.session.plan?.steps[0]?.status).toBe('pending');
    expect(revertResult.session.plan?.steps[0]?.notes).toBeUndefined();
  });

  it('summarises plans for telemetry logs without exposing full notes', () => {
    const session = sessionStore.create();
    const createResult = executeToolCall(
      toCall('update_plan', {
        entries: [
          { description: 'Map existing infra', status: 'pending', notes: null },
          { description: 'Draft update plan', status: 'pending', notes: null }
        ]
      }),
      session
    );
    const plan = createResult.session.plan;
    expect(plan).not.toBeNull();

    const summary = summarisePlanForTelemetry(plan);
    expect(summary.planId).toBe(plan?.id ?? null);
    expect(summary.steps).toHaveLength(2);
    expect(summary.steps[0]).toMatchObject({
      description: 'Map existing infra',
      status: 'pending'
    });

    const longNotes = 'n'.repeat(200);
    const updated = executeToolCall(
      toCall('update_plan', {
        entries: [
          { description: 'Map existing infra', status: 'in_progress', notes: longNotes },
          { description: 'Draft update plan', status: 'pending', notes: null }
        ]
      }),
      createResult.session
    );
    const trimmed = summarisePlanForTelemetry(updated.session.plan);
    expect(trimmed.steps[0]?.notes).toHaveLength(118);
    expect(trimmed.steps[0]?.notes?.endsWith('…')).toBe(true);
  });

  it('rejects empty plan payloads', () => {
    expect(() => planMutationInputSchema.parse({ entries: [] })).toThrow();
  });
});
