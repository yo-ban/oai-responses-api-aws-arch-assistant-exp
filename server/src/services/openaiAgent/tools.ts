// server/src/services/openaiAgent/tools.ts
// Declares function tool schemas shared with the OpenAI Responses API.
import type { FunctionTool, CustomTool, Tool } from 'openai/resources/responses/responses';
import {
  diagramMutationInputSchema,
  templatePatchInputSchema,
  readDiagramArgsSchema,
  readTemplateArgsSchema,
  planMutationInputSchema
} from '@openarch/schema';

export const updatePlanParameters = {
  type: 'object',
  required: ['entries'],
  properties: {
    entries: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          description: {
            type: 'string',
            minLength: 1,
            description: 'Todo or Task description.'
          },
          status: {
            type: 'string',
            enum: ['pending', 'in_progress', 'completed'],
            description: 'Lifecycle status for the step.'
          },
          notes: {
            type: ['string', 'null'],
            description: 'Context or blockers associated with the step (optional).' 
          }
        },
        required: ['description', 'status', 'notes'],
        additionalProperties: false
      },
      description: 'Ordered plan steps as they should appear post-mutation.'
    }
  },
  additionalProperties: false
} as const;

/**
 * Enables the agent to fetch either a summary or full diagram XML on demand.
 */
const readDiagramTool: FunctionTool = {
  type: 'function',
  name: 'read_diagram',
  description: 'Inspect the latest architecture diagram before reasoning about topology changes.',
  parameters: {
    type: 'object',
    required: ['detail'],
    properties: {
      detail: {
        type: 'string',
        enum: ['full', 'summary'],
        description: 'Specify whether to return the full XML or a condensed summary.'
      }
    },
    additionalProperties: false
  },
  strict: true
};

/**
 * Allows the agent to inspect the latest CloudFormation template before editing.
 */
const readTemplateTool: FunctionTool = {
  type: 'function',
  name: 'read_template',
  description: 'Retrieve the current CloudFormation template or a concise summary before modifying infrastructure code.',
  parameters: {
    type: 'object',
    required: ['detail', 'name'],
    properties: {
      detail: {
        type: ['string'],
        enum: ['full', 'summary'],
        description: 'Specify whether to return the full YAML or a condensed summary.'
      },
      name: {
        type: ['string', 'null'],
        description: 'Template filename.'
      }
    },
    additionalProperties: false
  },
  strict: true
};

/**
 * Applies an apply_patch update block to the existing diagram XML (update-only operations).
 */
const applyDiagramPatchTool: CustomTool = {
  type: 'custom',
  name: 'apply_diagram_patch',
  description:
    'Apply a raw apply_patch diff to the current Drawio XML (plain text payload). Only *** Update File: diagram.drawio sections are supported; adds, deletes, and moves are rejected.'
};

/**
 * Applies an apply_patch update across CloudFormation template files (add, update, delete).
 */
const applyTemplatePatchTool: CustomTool = {
  type: 'custom',
  name: 'apply_template_patch',
  description:
    'Apply a raw apply_patch diff across CloudFormation template files (plain text payload — no JSON). Use *** Update/Add/Delete File and optional *** Move to directives as needed.'
};

const updatePlanTool: FunctionTool = {
  type: 'function',
  name: 'update_plan',
  description: 'Replace the current plan or update existing step status/notes.',
  parameters: updatePlanParameters as unknown as Record<string, unknown>,
  strict: true
};

/**
 * Ordered list of function tools registered with the OpenAI Responses API client.
 */
export const tools: Tool[] = [
  readDiagramTool,
  readTemplateTool,
  applyDiagramPatchTool,
  applyTemplatePatchTool,
  updatePlanTool
];

export {
  readDiagramArgsSchema,
  readTemplateArgsSchema,
  diagramMutationInputSchema,
  templatePatchInputSchema,
  planMutationInputSchema
};
