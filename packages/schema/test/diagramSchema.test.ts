// packages/schema/test/diagramSchema.test.ts
// Verifies Drawio diagram validation rejects malformed XML before patches are committed.
import { describe, expect, it } from 'vitest';
import { diagramSchema } from '../src/index.js';

const validDiagram = `
<mxfile>
  <diagram id="initial">
    <mxGraphModel></mxGraphModel>
  </diagram>
</mxfile>
`;

describe('diagramSchema', () => {
  it('accepts well-formed Drawio XML fragments', () => {
    const parsed = diagramSchema.parse({ xml: validDiagram, updatedAt: new Date() });
    expect(parsed.xml).toContain('<mxGraphModel');
  });

  it('rejects diagrams missing the root closing tag', () => {
    const missingClose = '<mxfile><diagram id="x"><mxGraphModel></mxGraphModel></diagram>';
    expect(() => diagramSchema.parse({ xml: missingClose, updatedAt: new Date() })).toThrow(/<\/mxfile>/i);
  });

  it('rejects diagrams without an mxGraphModel element', () => {
    const missingGraphModel = '<mxfile><diagram id="x"></diagram></mxfile>';
    expect(() => diagramSchema.parse({ xml: missingGraphModel, updatedAt: new Date() })).toThrow(/mxGraphModel/);
  });
});
