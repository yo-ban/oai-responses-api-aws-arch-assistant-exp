// web/src/components/cloudFormationPanelTabs.test.ts
// Ensures tab-selection helpers for the CloudFormation panel stay predictable.
import { describe, expect, it } from 'vitest';
import type { CloudFormationTemplateFile } from '@openarch/schema';
import { resolveActiveTemplateName } from './cloudFormationPanelTabs.js';

const buildTemplate = (name: string): CloudFormationTemplateFile => ({
  name,
  template: {
    templateYaml: `Description: ${name}`,
    resourceCount: 0,
    warnings: []
  },
  updatedAt: new Date('2025-01-01T00:00:00Z')
});

describe('resolveActiveTemplateName', () => {
  it('returns null when no templates exist', () => {
    expect(resolveActiveTemplateName([], 'main.yaml')).toBeNull();
  });

  it('keeps the current selection when it exists', () => {
    const templates = [buildTemplate('a.yaml'), buildTemplate('b.yaml')];
    expect(resolveActiveTemplateName(templates, 'b.yaml')).toBe('b.yaml');
  });

  it('falls back to the first template when the current selection is missing', () => {
    const templates = [buildTemplate('c.yaml'), buildTemplate('d.yaml')];
    expect(resolveActiveTemplateName(templates, 'missing.yaml')).toBe('c.yaml');
  });
});
