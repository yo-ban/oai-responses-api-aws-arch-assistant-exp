// packages/schema/src/index.ts
// Defines shared validation schemas and TypeScript types for the OpenAI architecture assistant so server and web stay aligned.
import { z } from 'zod/v4';
import { parseDocument } from 'yaml';
import { cloudFormationParseOptions } from './cloudFormationYaml.js';

// ---------------------------------------------------------------------------
// Diagram schemas — keep Draw.io XML well-formed before committing to session
// ---------------------------------------------------------------------------

const drawioXmlStringSchema = z
  .string()
  .min(1, 'Drawio XML cannot be empty')
  .transform((value) => value.trim())
  .superRefine((value, ctx) => {
    if (!/<mxfile[\s>]/i.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Drawio XML must include <mxfile> root element.'
      });
    }
    if (!/<\/mxfile\s*>/i.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Drawio XML must terminate with </mxfile>.'
      });
    }
    if (!/<diagram[\s>]/i.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Drawio XML must contain at least one <diagram> section.'
      });
    }
    if (!/<mxGraphModel[\s>]/i.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Drawio XML must include an <mxGraphModel> element.'
      });
    }
  });

export const diagramDocumentSchema = z.object({
  xml: drawioXmlStringSchema,
  updatedAt: z.coerce.date()
});
export const diagramSchema = diagramDocumentSchema;

// ---------------------------------------------------------------------------
// Plan schemas — enforce deterministic planning metadata for FunctionTools
// ---------------------------------------------------------------------------

const planStepStatusSchema = z.enum(['pending', 'in_progress', 'completed']);

export const planStepSchema = z.object({
  id: z.string(),
  description: z.string().min(1, 'Plan step description cannot be empty'),
  status: planStepStatusSchema,
  notes: z.string().optional().nullable(),
  updatedAt: z.coerce.date()
});

export const planSchema = z.object({
  id: z.string(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  steps: z.array(planStepSchema)
});

// ---------------------------------------------------------------------------
// CloudFormation schemas — validate YAML before exposing to the UI / tools
// ---------------------------------------------------------------------------

const validateCloudFormationYaml = (value: string, ctx: z.RefinementCtx) => {
  try {
    const document = parseDocument(value, cloudFormationParseOptions);
    if (document.errors.length > 0) {
      const [firstError] = document.errors;
      ctx.addIssue({
        code: 'custom',
        message: `Failed to parse CloudFormation YAML: ${firstError.message}`,
        path: ['templateYaml']
      });
      return;
    }

    const contents = document.toJSON();
    if (contents === null || typeof contents !== 'object' || Array.isArray(contents)) {
      ctx.addIssue({
        code: 'custom',
        message: 'CloudFormation template must be a YAML mapping at the root level.',
        path: ['templateYaml']
      });
      return;
    }
    const resources = (contents as Record<string, unknown>).Resources;
    if (resources !== undefined && (resources === null || typeof resources !== 'object' || Array.isArray(resources))) {
      ctx.addIssue({
        code: 'custom',
        message: 'CloudFormation template Resources section must be a mapping.',
        path: ['templateYaml']
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown YAML parsing failure.';
    ctx.addIssue({
      code: 'custom',
      message: `Failed to parse CloudFormation YAML: ${message}`,
      path: ['templateYaml']
    });
  }
};

export const cloudFormationTemplateSchema = z
  .object({
    templateYaml: z.string().min(1, 'CloudFormation template cannot be empty'),
    resourceCount: z
      .number()
      .int()
      .nonnegative()
      .default(0),
    warnings: z.array(z.string()).optional()
  })
  .superRefine((value, ctx) => {
    validateCloudFormationYaml(value.templateYaml, ctx);
  });

export const cloudFormationTemplateFileSchema = z
  .object({
    name: z.string().min(1, 'Template name must not be empty'),
    template: cloudFormationTemplateSchema,
    updatedAt: z.coerce.date()
  })
  .describe('Named CloudFormation template tracked within the session.');

// ---------------------------------------------------------------------------
// Conversation schemas — shared assistant/user payload validation
// ---------------------------------------------------------------------------

export const assistantTextSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string()
});

// Tracks OpenAI response metadata required for store=true conversations.
export const openAiStateSchema = z
  .object({
    previousResponseId: z.string().optional(),
    conversationBuffer: z.array(z.unknown()).optional()
  })
  .default({});

// Mirrored client configuration used to display the current model settings.
export const uiConfigSchema = z.object({
  model: z.string(),
  temperature: z.number().optional(),
  maxOutputTokens: z.number().int().positive(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  storeResponses: z.boolean().optional(),
  temperatureSupported: z.boolean().optional()
});

// Core server session object shared across transports.
export const sessionStateSchema = z.object({
  id: z.string(),
  diagram: diagramDocumentSchema,
  cloudFormationFiles: z.array(cloudFormationTemplateFileSchema).default([]),
  history: z.array(assistantTextSchema),
  plan: planSchema.nullable().optional(),
  openAi: openAiStateSchema.default({})
});

// Response wrapper returned by REST endpoints (chat/export).
export const sessionEnvelopeSchema = z.object({
  session: sessionStateSchema,
  config: uiConfigSchema
});

// Client submissions may include a prompt, a user-supplied diagram, or both.
export const chatRequestSchema = z
  .object({
    sessionId: z.string().min(1, 'sessionId is required'),
    prompt: z.string().optional(),
    userDiagram: diagramDocumentSchema.optional()
  })
  .superRefine((value, ctx) => {
    if (!value.prompt && !value.userDiagram) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide a prompt or a diagram update.',
        path: ['prompt']
      });
    }
  });

const traceReasoningEntrySchema = z.object({
  type: z.literal('reasoning'),
  timestamp: z.string(),
  summary: z.array(z.string()).optional()
});

const traceToolEntrySchema = z.object({
  type: z.literal('tool'),
  timestamp: z.string(),
  name: z.string(),
  callId: z.string(),
  phase: z.enum(['call', 'result']),
  status: z.enum(['pending', 'success', 'error']),
  message: z.string().optional(),
  arguments: z.unknown().optional(),
  output: z.unknown().optional(),
  errorType: z.string().optional(),
  hint: z.string().optional(),
  patchPreview: z.string().optional()
});

const traceEntrySchema = z.union([traceReasoningEntrySchema, traceToolEntrySchema]);

export const traceSchema = z.array(traceEntrySchema);

// ---------------------------------------------------------------------------
// Tool argument schemas — mirrored by FunctionTool JSON definitions
// ---------------------------------------------------------------------------

export const readDiagramArgsSchema = z.object({
  detail: z.enum(['full', 'summary']).optional()
});

export const readTemplateArgsSchema = z.object({
  detail: z.enum(['full', 'summary']).optional(),
  name: z.string().min(1, 'Template name must not be empty').nullable().optional()
});

export const diagramMutationInputSchema = z.object({
  patch: z
    .string()
    .min(1, 'Diagram patch cannot be empty')
    .describe('Unified diff (apply_patch style) transforming the current Drawio XML.')
});

export const diagramCreateInputSchema = z.object({
  fullXml: z
    .string()
    .min(1, 'Drawio XML cannot be empty')
    .describe('Complete Drawio XML string to initialize the workspace.')
});

export const templatePatchInputSchema = z.object({
  patch: z
    .string()
    .min(1, 'Template patch cannot be empty')
    .describe('Unified diff (apply_patch style) transforming CloudFormation template files.')
});

export const planMutationInputSchema = z
  .object({
    entries: z
      .array(
        z.object({
          description: z.string().min(1, 'Plan step description must not be empty'),
          status: planStepStatusSchema,
          notes: z.string().nullable()
        })
      )
      .min(1, 'Provide at least one plan step')
  })
  .describe(
    'Authoritative plan snapshot ordered as it should appear. Provide null for status or notes when leaving them unspecified.'
  );

// ---------------------------------------------------------------------------
// API payloads — chat request/response envelopes consumed by server & web
// ---------------------------------------------------------------------------

// Turn result returned to the frontend after each agent iteration.
export const chatResponseSchema = z.object({
  message: assistantTextSchema,
  session: sessionStateSchema,
  trace: traceSchema.default([])
});

export type Diagram = z.infer<typeof diagramSchema>;
export type CloudFormationTemplateFile = z.infer<typeof cloudFormationTemplateFileSchema>;
export type AssistantText = z.infer<typeof assistantTextSchema>;
export type CloudFormationTemplate = z.infer<typeof cloudFormationTemplateSchema>;
export type SessionState = z.infer<typeof sessionStateSchema>;
export type UiConfig = z.infer<typeof uiConfigSchema>;
export type SessionEnvelope = z.infer<typeof sessionEnvelopeSchema>;
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
export type TraceEntry = z.infer<typeof traceEntrySchema>;
export type ReadDiagramArgs = z.infer<typeof readDiagramArgsSchema>;
export type ReadTemplateArgs = z.infer<typeof readTemplateArgsSchema>;
export type DiagramMutationInput = z.infer<typeof diagramMutationInputSchema>;
export type DiagramCreateInput = z.infer<typeof diagramCreateInputSchema>;
export type TemplatePatchInput = z.infer<typeof templatePatchInputSchema>;
export type Plan = z.infer<typeof planSchema>;
export type PlanStep = z.infer<typeof planStepSchema>;
export type PlanMutationInput = z.infer<typeof planMutationInputSchema>;
export type OpenAiState = z.infer<typeof openAiStateSchema>;
