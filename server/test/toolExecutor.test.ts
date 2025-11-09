// server/test/toolExecutor.test.ts
// Validates tool executor behaviour for CloudFormation multi-file support to keep agent outputs predictable.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ResponseFunctionToolCall } from 'openai/resources/responses/responses';
import { executeToolCall } from '../src/services/openaiAgent/toolExecutor.js';
import { sessionStore } from '../src/services/sessionStore.js';
import { cloudFormationTemplateFileSchema } from '@openarch/schema';

const buildCall = (
  overrides: Partial<ResponseFunctionToolCall>
): ResponseFunctionToolCall =>
  ({
    id: 'call-1',
    call_id: 'call-1',
    type: 'function_call',
    name: 'read_template',
    arguments: '{}',
    ...overrides
  } as ResponseFunctionToolCall);

describe('executeToolCall read_template', () => {
  beforeEach(() => {
    sessionStore.clear();
  });

  afterEach(() => {
    sessionStore.clear();
  });

  it('summarises available template files', () => {
    const session = sessionStore.create();
    const call = buildCall({
      arguments: JSON.stringify({ detail: 'summary' })
    });
    const execution = executeToolCall(call, session);

    expect(execution.output).toMatchObject({
      summary: {
        templates: []
      }
    });
    expect(execution.session.cloudFormationFiles).toEqual(session.cloudFormationFiles);
  });

  it('returns a specific template when requested by name', () => {
    const session = sessionStore.create();
    const templateYaml = 'AWSTemplateFormatVersion: "2010-09-09"\nDescription: Main template';
    session.cloudFormationFiles = [
      cloudFormationTemplateFileSchema.parse({
        name: 'main.yaml',
        template: {
          templateYaml,
          resourceCount: 0,
          warnings: []
        },
        updatedAt: new Date()
      })
    ];
    const call = buildCall({
      arguments: JSON.stringify({ detail: 'full', name: 'main.yaml' })
    });
    const execution = executeToolCall(call, session);

    expect(execution.output).toMatchObject({
      templateName: 'main.yaml',
      templateText: expect.stringContaining('AWSTemplateFormatVersion'),
      availableTemplates: expect.any(Array)
    });
  });

  it('surfaces an error when the template name does not exist', () => {
    const session = sessionStore.create();
    session.cloudFormationFiles = [
      cloudFormationTemplateFileSchema.parse({
        name: 'app.yaml',
        template: {
          templateYaml: 'Resources: {}',
          resourceCount: 0,
          warnings: []
        },
        updatedAt: new Date()
      })
    ];
    const call = buildCall({
      arguments: JSON.stringify({ detail: 'full', name: 'network.yaml' })
    });
    const execution = executeToolCall(call, session);

    expect(execution.output).toMatchObject({
      status: 'error',
      errorType: 'template_missing',
      message: expect.stringContaining('network.yaml'),
      availableTemplates: expect.arrayContaining([
        expect.objectContaining({ name: 'app.yaml' })
      ])
    });
  });
});

describe('executeToolCall apply_diagram_patch', () => {
  beforeEach(() => {
    sessionStore.clear();
  });

  afterEach(() => {
    sessionStore.clear();
  });

  it('applies diagram updates when given an update-only patch', () => {
    const session = sessionStore.create();
    const patch = `*** Begin Patch\n*** Update File: diagram.drawio\n@@\n   <diagram id="initial" name="Initial">\n     <mxGraphModel dx="1024" dy="768" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1200" pageHeight="800" background="#ffffff">\n       <root>\n         <mxCell id="0" />\n         <mxCell id="1" parent="0" />\n+        <mxCell id="2" parent="0" />\n       </root>\n     </mxGraphModel>\n   </diagram>\n </mxfile>\n*** End Patch`;

    const call: ResponseFunctionToolCall = {
      id: 'call-1',
      call_id: 'call-1',
      type: 'function_call',
      name: 'apply_diagram_patch',
      arguments: JSON.stringify({ patch })
    };

    const execution = executeToolCall(call, session);
    expect(execution.output).toMatchObject({ status: 'applied', characters: expect.any(Number) });
    expect(execution.session.diagram.xml).toContain('id="2"');
  });

  it('rejects patches containing unsupported operations', () => {
    const session = sessionStore.create();
    const patch = ['*** Begin Patch', '*** Add File: new.drawio', '+<xml />', '*** End Patch'].join('\n');

    const call: ResponseFunctionToolCall = {
      id: 'call-1',
      call_id: 'call-1',
      type: 'function_call',
      name: 'apply_diagram_patch',
      arguments: JSON.stringify({ patch })
    };

    const execution = executeToolCall(call, session);
    expect(execution.output).toMatchObject({ status: 'error', errorType: 'patch_failed' });
    expect(execution.output).toMatchObject({ message: expect.stringContaining('Update File') });
  });
});

describe('executeToolCall apply_template_patch', () => {
  beforeEach(() => {
    sessionStore.clear();
  });

  afterEach(() => {
    sessionStore.clear();
  });

  it('updates the default template when patching main.yaml', () => {
    const session = sessionStore.create();
    const patch = [
      '*** Begin Patch',
      '*** Add File: main.yaml',
      '+AWSTemplateFormatVersion: "2010-09-09"',
      '+Description: Updated template',
      '*** End Patch'
    ].join('\n');

    const call = {
      id: 'call-1',
      call_id: 'call-1',
      type: 'function_call',
      name: 'apply_template_patch',
      arguments: JSON.stringify({ patch })
    } as ResponseFunctionToolCall;

    const execution = executeToolCall(call, session);

    expect(execution.output).toMatchObject({
      status: 'applied',
      templates: expect.arrayContaining([expect.objectContaining({ name: 'main.yaml' })])
    });
    expect(execution.session.cloudFormationFiles[0]?.template.templateYaml).toContain('Description: Updated template');
  });

  it('returns a structured error when patching a missing file', () => {
    const session = sessionStore.create();
    session.cloudFormationFiles = [
      cloudFormationTemplateFileSchema.parse({
        name: 'existing.yaml',
        template: {
          templateYaml: 'Resources: {}',
          resourceCount: 0,
          warnings: []
        },
        updatedAt: new Date()
      })
    ];
    const patch = [
      '*** Begin Patch',
      '*** Update File: missing.yaml',
      '@@',
      '-line',
      '+line',
      '*** End Patch'
    ].join('\n');

    const call = {
      id: 'call-1',
      call_id: 'call-1',
      type: 'function_call',
      name: 'apply_template_patch',
      arguments: JSON.stringify({ patch })
    } as ResponseFunctionToolCall;

    const execution = executeToolCall(call, session);
    expect(execution.output).toMatchObject({ status: 'error', errorType: 'patch_failed' });
  });
});
