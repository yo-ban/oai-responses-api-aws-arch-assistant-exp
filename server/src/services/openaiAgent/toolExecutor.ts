// server/src/services/openaiAgent/toolExecutor.ts
// Executes tool function calls, returning structured outputs for the agent loop.
import type { ResponseFunctionToolCall } from 'openai/resources/responses/responses';
import { planMutationInputSchema, type CloudFormationTemplateFile, type SessionState } from '@openarch/schema';
import { readDiagramArgsSchema, readTemplateArgsSchema, diagramMutationInputSchema, templatePatchInputSchema } from './tools.js';
import { applyDiagramMutation, applyTemplatePatchSet, ensureTrailingNewline } from './patch.js';
import { buildPlanFromEntries } from './plan.js';

/**
 * Result returned after running a tool, containing the potentially mutated session and structured output.
 */
export type ToolExecution = {
  session: SessionState;
  output: unknown;
};

/**
 * Function signature for executors that realise a function tool call into application state changes.
 */
export type ResponseExecutor = (
  call: ResponseFunctionToolCall,
  session: SessionState
) => ToolExecution;

/**
 * Parses tool call arguments with optional defaults while preserving zod validation guarantees.
 *
 * @param schema - Zod schema used to validate the call payload.
 * @param payload - JSON serialised arguments provided by the model.
 * @param fallback - Optional defaults applied before validation.
 * @param toolName - Tool name for inclusion in error messages.
 * @returns Strongly typed argument set ready for execution.
 */
const safeParse = <T>(
  schema: { parse: (value: unknown) => T },
  payload: string | undefined,
  fallback?: Record<string, unknown>,
  toolName?: string
): T => {
  try {
    const parsed = payload ? JSON.parse(payload) : {};
    // Merge tool-supplied defaults before validating with zod so we respect optional fields
    const merged = { ...(fallback ?? {}), ...(parsed as Record<string, unknown>) };
    return schema.parse(merged);
  } catch (error) {
    throw new Error(`Failed to parse arguments for ${toolName ?? 'tool'}: ${error}`);
  }
};

/**
 * Determines whether an arbitrary error exposes a Zod-style `issues` collection so we can extract messages.
 *
 * @param error - Unknown throwable caught during tool execution.
 * @returns True when the error matches the shape emitted by Zod validators.
 */
const isZodLikeError = (
  error: unknown
): error is { issues: Array<{ message?: string | undefined }> } =>
  Boolean(
    error &&
      typeof error === 'object' &&
      'issues' in (error as Record<string, unknown>) &&
      Array.isArray((error as { issues?: unknown }).issues)
  );

/**
 * Converts validation or patch errors into concise messages suitable for returning to the agent.
 *
 * @param error - Arbitrary error raised while running a tool executor.
 * @returns Human-readable summary prioritising Zod validation issues when available.
 */
const formatToolError = (error: unknown): string => {
  if (isZodLikeError(error)) {
    const messages = (error.issues as Array<{ message?: string }>).reduce<string[]>(
      (acc, issue) => {
        if (issue.message) {
          acc.push(issue.message);
        }
        return acc;
      },
      []
    );
    const uniqueMessages = Array.from(new Set(messages));
    if (uniqueMessages.length > 0) {
      return uniqueMessages.join('; ');
    }
  }
  return error instanceof Error ? error.message : 'Patch failed.';
};

/**
 * Normalises the requested template name, defaulting to the first available file when none is provided.
 *
 * @param name - Raw template name supplied by the agent (may be null or whitespace).
 * @param files - CloudFormation files currently tracked in the session.
 * @returns Chosen template name or null when no files exist yet.
 */
const resolveTemplateName = (
  name: string | null | undefined,
  files: CloudFormationTemplateFile[]
): string | null => {
  if (typeof name === 'string' && name.trim().length > 0) {
    return name.trim();
  }
  return files[0]?.name ?? null;
};

/**
 * Convenience accessor that exposes tracked CloudFormation files, improving readability at call sites.
 *
 * @param session - Current conversational session containing diagram and template artefacts.
 * @returns Array of known CloudFormation template files.
 */
const listTemplateFiles = (session: SessionState): CloudFormationTemplateFile[] => session.cloudFormationFiles;

/**
 * Serialises CloudFormation file metadata for agent responses without leaking full YAML content.
 *
 * @param files - CloudFormation files to summarise.
 * @returns Array of summary objects capturing timestamps, resource counts, and warnings.
 */
const extractDescription = (templateYaml: string): string | null => {
  const match = templateYaml.match(/^[ \t]*Description:[ \t]*(.+)$/im);
  return match ? match[1].trim() : null;
};

const serialiseTemplateSummaries = (files: CloudFormationTemplateFile[]) =>
  files.map((file) => ({
    name: file.name,
    updatedAt:
      file.updatedAt instanceof Date
        ? file.updatedAt.toISOString()
        : new Date(file.updatedAt).toISOString(),
    resourceCount: file.template.resourceCount,
    warnings: file.template.warnings ?? [],
    description: extractDescription(file.template.templateYaml) ?? undefined
  }));


/**
 * Dispatches the provided function call to the appropriate tool implementation and maps its result into a
 * `ToolExecution`. Tool failures bubble up as structured errors so the agent can request retries.
 *
 * @param call - Tool call definition emitted by the Responses API.
 * @param session - Current mutable session snapshot.
 * @returns Updated session plus a serialisable result payload.
 */
export const executeToolCall: ResponseExecutor = (call, session) => {
  switch (call.name) {
    case 'read_diagram': {
      const args = safeParse(readDiagramArgsSchema, call.arguments, { detail: 'full' }, call.name);
      const detail = args.detail ?? 'full';
      if (detail === 'summary') {
        // Provide a lightweight snapshot so the model can decide whether a full fetch is necessary
        return {
          session,
          output: {
            summary: {
              characters: session.diagram.xml.length,
              preview: session.diagram.xml.slice(0, 240)
            },
            updatedAt: session.diagram.updatedAt.toISOString()
          }
        };
      }
      return {
        session,
        output: {
          // Ensures downstream patches always receive a newline-terminated document
          diagramXml: ensureTrailingNewline(session.diagram.xml)
        }
      };
    }
    case 'read_template': {
      const args = safeParse(readTemplateArgsSchema, call.arguments, { detail: 'summary', name: null }, call.name);
      const detail = args.detail ?? 'full';
      const files = listTemplateFiles(session);
      const availableTemplates = serialiseTemplateSummaries(files);
      if (detail === 'summary') {
        // Surface basic stats so the model avoids downloading large templates unnecessarily
        return {
          session,
          output: {
            summary: {
              templates: availableTemplates
            }
          }
        };
      }
      const templateNameInput = args.name as string | null | undefined;
      const templateName = resolveTemplateName(templateNameInput, files);
      if (files.length === 0) {
        return {
          session,
          output: {
            status: 'info',
            message: 'No CloudFormation templates exist yet. Use apply_template_patch with *** Add File to create one before reading.',
            availableTemplates
          }
        };
      }
      let targetFile: CloudFormationTemplateFile | undefined;
      if (templateName) {
        targetFile = files.find((file) => file.name === templateName);
      }
      if (!targetFile && (templateNameInput === null || templateNameInput === undefined)) {
        targetFile = files[0];
      }
      if (!targetFile || !templateName) {
        const requestedName =
          typeof templateNameInput === 'string' && templateNameInput.trim().length > 0
            ? templateNameInput.trim()
            : templateName ?? 'unspecified';
        return {
          session,
          output: {
            status: 'error',
            errorType: 'template_missing',
            message: `Template "${requestedName}" does not exist. Create it or choose one of the available templates before reading.`,
            availableTemplates
          }
        };
      }
      const resolvedName = targetFile.name;
      return {
        session,
        output: {
          // Preserve trailing newline so diff-based updates remain stable
          templateName: resolvedName,
          templateText: ensureTrailingNewline(targetFile.template.templateYaml),
          resourceCount: targetFile.template.resourceCount,
          warnings: targetFile.template.warnings ?? [],
          availableTemplates
        }
      };
    }
    case 'apply_diagram_patch': {
      const args = safeParse(diagramMutationInputSchema, call.arguments, undefined, call.name);
      try {
        const nextDiagram = applyDiagramMutation(session.diagram, args);
        const nextSession: SessionState = {
          ...session,
          diagram: nextDiagram,
          history: [...session.history]
        };
        return {
          session: nextSession,
          output: {
            status: 'applied',
            message: 'Diagram patched.',
            characters: nextDiagram.xml.length
          }
        };
      } catch (error) {
        const message = formatToolError(error);
        return {
          session,
          output: {
            status: 'error',
            errorType: 'patch_failed',
            message,
            hint:
              'Re-read the latest diagram via read_diagram(detail="full") and regenerate an apply_patch block with *** Update File: diagram.drawio (no adds, deletes, or moves).',
            patchPreview:
              typeof args.patch === 'string'
                ? args.patch.split('\n').slice(0, 20).join('\n')
                : undefined
          }
        };
      }
    }
    case 'apply_template_patch': {
      const args = safeParse(templatePatchInputSchema, call.arguments, undefined, call.name);
      try {
        const currentFiles = listTemplateFiles(session);
        const { files: nextFiles } = applyTemplatePatchSet(currentFiles, args);
        const templateSummaries = serialiseTemplateSummaries(nextFiles);
        const nextSession: SessionState = {
          ...session,
          cloudFormationFiles: nextFiles,
          history: [...session.history]
        };
        return {
          session: nextSession,
          output: {
            status: 'applied',
            templates: templateSummaries,
            message: 'CloudFormation templates patched.'
          }
        };
      } catch (error) {
        const message = formatToolError(error);
        const availableTemplates = serialiseTemplateSummaries(listTemplateFiles(session));
        return {
          session,
          output: {
            status: 'error',
            errorType: 'patch_failed',
            message,
            hint:
              'Ensure the patch references existing templates or uses *** Add File to introduce new ones. Re-run read_template(detail="full", name=null) to refresh context before retrying.',
            patchPreview:
              typeof args.patch === 'string'
                ? args.patch.split('\n').slice(0, 20).join('\n')
                : undefined,
            templates: availableTemplates
          }
        };
      }
    }
    case 'update_plan': {
      const args = safeParse(planMutationInputSchema, call.arguments, undefined, call.name);
      const nextPlan = buildPlanFromEntries(session.plan, args.entries);
      const nextSession: SessionState = {
        ...session,
        plan: nextPlan,
        history: [...session.history]
      };

      return {
        session: nextSession,
        output: {
          status: session.plan ? 'updated' : 'created',
          plan: nextPlan,
          message: session.plan ? 'Plan updated.' : 'Plan initialised.'
        }
      };
    }
    default:
      throw new Error(`Unsupported tool call: ${call.name}`);
  }
};
