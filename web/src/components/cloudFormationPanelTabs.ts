// web/src/components/cloudFormationPanelTabs.ts
// Helper utilities for the CloudFormation panel to keep tab-selection logic testable.
import type { CloudFormationTemplateFile } from '@openarch/schema';

/**
 * Resolves the active template name, falling back to the first template when the previous
 * selection is missing. Returns null when no templates exist.
 */
export const resolveActiveTemplateName = (
  templates: CloudFormationTemplateFile[],
  current: string | null | undefined
): string | null => {
  if (templates.length === 0) {
    return null;
  }
  if (current && templates.some((file) => file.name === current)) {
    return current;
  }
  return templates[0]?.name ?? null;
};
