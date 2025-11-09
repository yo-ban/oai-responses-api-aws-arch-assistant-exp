// packages/schema/test/chatRequest.test.ts
// Validates key behaviors of the shared chat request schema so transports reject malformed payloads.
import { describe, expect, it } from 'vitest';
import { chatRequestSchema, diagramSchema } from '../src/index.js';

const sampleDiagram = diagramSchema.parse({
  xml: '<mxfile><diagram id="app"><mxGraphModel></mxGraphModel></diagram></mxfile>',
  updatedAt: new Date()
});

describe('chatRequestSchema', () => {
  it('accepts prompt-only payloads', () => {
    const parsed = chatRequestSchema.parse({ sessionId: 'abc', prompt: 'Generate architecture' });
    expect(parsed.prompt).toBe('Generate architecture');
  });

  it('accepts diagram-only payloads', () => {
    const parsed = chatRequestSchema.parse({ sessionId: 'abc', userDiagram: sampleDiagram });
    expect(parsed.userDiagram.xml).toContain('<mxfile>');
  });

  it('rejects empty payloads', () => {
    expect(() => chatRequestSchema.parse({ sessionId: 'abc' })).toThrow();
  });
});
