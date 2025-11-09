// server/test/diagramPatch.test.ts
// Confirms that the default diagram XML accepts the agent's S3 bucket patch without structural errors.
import { describe, expect, it } from 'vitest';
import { SessionStore } from '../src/services/sessionStore.js';
import { applyDiagramMutation } from '../src/services/openaiAgent/patch.js';

describe('applyDiagramMutation', () => {
  it('adds the S3 bucket cell to the default diagram XML', () => {
    const store = new SessionStore();
    const session = store.create();
    const patch = `*** Begin Patch\n*** Update File: diagram.drawio\n@@\n   <diagram id="initial" name="Initial">\n     <mxGraphModel dx="1024" dy="768" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1200" pageHeight="800" background="#ffffff">\n       <root>\n         <mxCell id="0" />\n         <mxCell id="1" parent="0" />\n+        <mxCell id="s3bucket1" value="S3 Bucket" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#F8FAFD;strokeColor=#1F6FEB;fontStyle=1;align=center;verticalAlign=middle;shadow=0;" vertex="1" parent="1">\n+          <mxGeometry x="80" y="80" width="160" height="80" as="geometry" />\n+        </mxCell>\n       </root>\n     </mxGraphModel>\n   </diagram>\n </mxfile>\n*** End Patch\n`;

    const updatedDiagram = applyDiagramMutation(session.diagram, { patch });

    expect(updatedDiagram.xml).toContain('id="s3bucket1"');
    expect(updatedDiagram.xml).toContain('<mxGeometry x="80" y="80" width="160" height="80" as="geometry" />');
    expect(updatedDiagram.xml).toContain('<mxCell id="1" parent="0" />');
    expect(updatedDiagram.xml).toMatch(
      /<mxCell id="1" parent="0" \/>\s+<mxCell id="s3bucket1" value="S3 Bucket"/
    );
  });

  it('rejects patches that attempt to add or delete files', () => {
    const store = new SessionStore();
    const session = store.create();
    const patch = ['*** Begin Patch', '*** Add File: new.drawio', '+<xml />', '*** End Patch'].join('\n');

    expect(() => applyDiagramMutation(session.diagram, { patch })).toThrow(
      /Diagram patches must target diagram\.drawio/
    );
  });
});
