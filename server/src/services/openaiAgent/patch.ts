// server/src/services/openaiAgent/patch.ts
// Houses helpers for applying apply_patch-format diffs and normalising diagram/template payloads.
import {
  cloudFormationTemplateSchema,
  cloudFormationTemplateFileSchema,
  diagramSchema,
  type CloudFormationTemplateFile,
  type Diagram,
  type DiagramMutationInput,
  type TemplatePatchInput
} from '@openarch/schema';
import {
  ApplyPatchError,
  textToPatch,
  patchToCommit,
  ActionType
} from '../../utils/applyPatch.js';

/**
 * Appends a trailing newline to diff inputs so apply_patch operations remain stable across updates.
 *
 * @param value - Text to normalise before patching.
 * @returns Original value with a guaranteed trailing newline.
 */
export const ensureTrailingNewline = (value: string): string => (value.endsWith('\n') ? value : `${value}\n`);

/**
 * Hydrates Draw.io XML into a schema-validated diagram object, ensuring timestamps remain consistent.
 *
 * @param xml - Raw Draw.io XML payload.
 * @param timestamp - Optional timestamp applied to the diagram update.
 * @returns Normalised diagram document.
 */
const normaliseDiagram = (xml: string, timestamp = new Date()): Diagram =>
  diagramSchema.parse({
    xml,
    updatedAt: timestamp
  });

/**
 * Applies a diff patch to the current diagram XML and returns the updated diagram artefact.
 *
 * @param current - Existing diagram snapshot from the session.
 * @param input - Tool input carrying the apply_patch diff.
 * @returns Updated diagram after patch application.
 */
const DIAGRAM_FILE_NAME = 'diagram.drawio';

/**
 * Applies an apply_patch update to the current Draw.io XML and enforces update-only operations.
 *
 * @param current - Existing diagram snapshot from the session.
 * @param input - Tool input carrying the apply_patch diff.
 * @returns Updated diagram after patch application.
 */
export const applyDiagramMutation = (current: Diagram, input: DiagramMutationInput): Diagram => {
  const trimmedPatch = input.patch.trim();
  if (!trimmedPatch.startsWith('*** Begin Patch')) {
    throw new Error('Patch must start with *** Begin Patch.');
  }

  const baseline = ensureTrailingNewline(current.xml);
  let parsedPatch;
  try {
    const { patch } = textToPatch(trimmedPatch, { [DIAGRAM_FILE_NAME]: baseline });
    parsedPatch = patch;
  } catch (error) {
    const reason = error instanceof ApplyPatchError ? error.message : error instanceof Error ? error.message : 'Unknown patch failure.';
    throw new Error(`Patch application failed: ${reason}`);
  }

  const actions = Object.entries(parsedPatch.actions);
  if (actions.length !== 1 || actions[0][0] !== DIAGRAM_FILE_NAME) {
    throw new Error('Diagram patches must target diagram.drawio using *** Update File.');
  }

  const [path, action] = actions[0];
  if (action.type !== ActionType.UPDATE) {
    throw new Error('Diagram patches only support *** Update File sections.');
  }
  if (action.movePath && action.movePath !== path) {
    throw new Error('Diagram patches do not support *** Move to directives.');
  }

  try {
    const commit = patchToCommit(parsedPatch, { [DIAGRAM_FILE_NAME]: baseline });
    const change = commit.changes[path];
    if (!change || change.type !== ActionType.UPDATE || typeof change.newContent !== 'string') {
      throw new Error('Diagram patch did not produce updated content.');
    }
    return normaliseDiagram(change.newContent.trim());
  } catch (error) {
    const reason = error instanceof ApplyPatchError ? error.message : error instanceof Error ? error.message : 'Unknown patch failure.';
    throw new Error(`Patch application failed: ${reason}`);
  }
};

/**
 * Normalises raw Draw.io XML when seeding an entirely new diagram for the session.
 *
 * @param input - Tool input containing the full XML payload.
 * @returns Diagram document ready to persist.
 */
/**
 * Applies an apply_patch update across all tracked CloudFormation template files.
 *
 * @param files - Existing CloudFormation files associated with the session.
 * @param input - Tool input carrying a raw apply_patch diff spanning files.
 * @returns Updated file set alongside the primary template selection.
 */
export const applyTemplatePatchSet = (
  files: CloudFormationTemplateFile[],
  input: TemplatePatchInput
): { files: CloudFormationTemplateFile[]; } => {
  const trimmedPatch = input.patch.trim();
  if (!trimmedPatch.startsWith('*** Begin Patch')) {
    throw new Error('Patch must start with *** Begin Patch.');
  }

  const baselineFiles = new Map<string, CloudFormationTemplateFile>();
  const workingContents = new Map<string, string>();
  for (const file of files) {
    baselineFiles.set(file.name, file);
    workingContents.set(file.name, file.template.templateYaml);
  }

  const currentFilesObject: Record<string, string> = {};
  for (const [name, content] of workingContents.entries()) {
    currentFilesObject[name] = ensureTrailingNewline(content);
  }

  let commit;
  try {
    const { patch } = textToPatch(trimmedPatch, currentFilesObject);
    commit = patchToCommit(patch, currentFilesObject);
  } catch (error) {
    const reason = error instanceof ApplyPatchError ? error.message : error instanceof Error ? error.message : 'Unknown patch failure.';
    throw new Error(`Patch application failed: ${reason}`);
  }

  for (const [path, change] of Object.entries(commit.changes)) {
    switch (change.type) {
      case ActionType.DELETE:
        workingContents.delete(path);
        baselineFiles.delete(path);
        break;
      case ActionType.ADD: {
        const content = (change.newContent ?? '').trimEnd();
        workingContents.set(path, content);
        baselineFiles.delete(path);
        break;
      }
      case ActionType.UPDATE: {
        const target = change.movePath ?? path;
        const content = (change.newContent ?? '').trimEnd();
        if (change.movePath && change.movePath !== path) {
          const previous = baselineFiles.get(path);
          baselineFiles.delete(path);
          if (previous) {
            baselineFiles.set(target, { ...previous, name: target });
          }
          workingContents.delete(path);
        }
        workingContents.set(target, content);
        break;
      }
      default:
        throw new Error(`Unsupported patch action for ${path}.`);
    }
  }

  const timestamp = new Date();
  const nextFiles: CloudFormationTemplateFile[] = Array.from(workingContents.entries()).map(([name, content]) => {
    const previous = baselineFiles.get(name);
    const template = cloudFormationTemplateSchema.parse({
      templateYaml: content,
      resourceCount: previous?.template.resourceCount ?? 0,
      warnings: previous?.template.warnings ?? []
    });
    return cloudFormationTemplateFileSchema.parse({
      name,
      template,
      updatedAt: timestamp
    });
  });

  nextFiles.sort((a, b) => a.name.localeCompare(b.name));
  if (nextFiles.length === 0) {
    throw new Error('Patch removed all CloudFormation templates.');
  }

  return {
    files: nextFiles
  };
};
