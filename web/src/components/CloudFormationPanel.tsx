// web/src/components/CloudFormationPanel.tsx
// Displays the latest CloudFormation template with a quick copy helper for user inspection.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CloudFormationTemplateFile } from '@openarch/schema';
import { resolveActiveTemplateName } from './cloudFormationPanelTabs.js';

export type CloudFormationPanelProps = {
  templates: CloudFormationTemplateFile[];
  collapsed: boolean;
  onToggle: () => void;
};

/**
 * Shows the current CloudFormation templates and offers quick copy/expand controls.
 *
 * @param templates - Templates returned by the session (may include multiple files).
 * @param collapsed - When true, hides the template body in the UI.
 * @param onToggle - Handler invoked when the user collapses or expands the panel.
 * @returns CloudFormation inspector panel component.
 */
export const CloudFormationPanel = ({ templates, collapsed, onToggle }: CloudFormationPanelProps) => {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(() => resolveActiveTemplateName(templates, null));
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    setSelectedName((previous) => resolveActiveTemplateName(templates, previous));
  }, [templates]);

  const active = useMemo(() => {
    const resolved = resolveActiveTemplateName(templates, selectedName);
    if (!resolved) {
      return null;
    }
    return templates.find((file) => file.name === resolved) ?? null;
  }, [templates, selectedName]);

  const handleSelect = (name: string) => {
    setSelectedName(name);
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (templates.length === 0) {
      return;
    }
    const moveFocus = (nextIndex: number) => {
      const file = templates[nextIndex];
      if (!file) {
        return;
      }
      setSelectedName(file.name);
      const node = tabRefs.current[file.name];
      node?.focus();
    };

    switch (event.key) {
      case 'ArrowRight': {
        event.preventDefault();
        const next = (index + 1) % templates.length;
        moveFocus(next);
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        const next = (index - 1 + templates.length) % templates.length;
        moveFocus(next);
        break;
      }
      case 'Home': {
        event.preventDefault();
        moveFocus(0);
        break;
      }
      case 'End': {
        event.preventDefault();
        moveFocus(templates.length - 1);
        break;
      }
      default:
        break;
    }
  };

  /**
   * Copies the template contents to the clipboard and surfaces lightweight feedback.
   */
  const copyTemplate = async () => {
    if (!active) {
      return;
    }
    try {
      // Clipboard writes keep the panel read-only while still allowing quick exports
      await navigator.clipboard.writeText(active.template.templateYaml);
      setFeedback('Copied to clipboard.');
      setTimeout(() => setFeedback(null), 2000);
    } catch (error) {
      console.error('Copy failed', error);
      setFeedback('Copy failed.');
    }
  };

  const downloadTemplate = () => {
    if (!active) {
      return;
    }
    try {
      const blob = new Blob([active.template.templateYaml], { type: 'text/yaml' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = active.name || 'template.yaml';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setFeedback('Downloaded template.');
      setTimeout(() => setFeedback(null), 2000);
    } catch (error) {
      console.error('Download failed', error);
      setFeedback('Download failed.');
    }
  };

  return (
    <section className={`cfn-panel${collapsed ? ' cfn-panel--collapsed' : ''}`}>
      <header className="cfn-panel__header">
        <button
          type="button"
          className="cfn-panel__header-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
        >
          <div className="cfn-panel__header-left">
            <h2>CloudFormation</h2>
            <span>
              {templates.length === 0
                ? 'No templates yet'
                : templates.length === 1
                  ? '1 template'
                  : `${templates.length} templates`}
            </span>
          </div>
          <span className="cfn-panel__header-indicator" aria-hidden>
            {collapsed ? 'Expand' : 'Collapse'}
          </span>
        </button>
        <div className="cfn-panel__actions" />
      </header>
      {!collapsed && (
        <div className="cfn-panel__body">
          {templates.length > 0 && (
            <div className="cfn-panel__tabs" role="tablist" aria-label="CloudFormation templates">
              {templates.map((file, index) => {
                const isActive = active?.name === file.name;
                return (
                  <button
                    key={file.name}
                    ref={(node) => {
                      tabRefs.current[file.name] = node;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    tabIndex={isActive ? 0 : -1}
                    className={`cfn-panel__tab${isActive ? ' cfn-panel__tab--active' : ''}`}
                    onClick={() => handleSelect(file.name)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                  >
                    {file.name}
                  </button>
                );
              })}
            </div>
          )}
          {templates.length === 0 ? (
            <div className="cfn-panel__empty">No CloudFormation templates yet.</div>
          ) : (
            <div className="cfn-panel__editor">
              <div className="cfn-panel__toolbar" role="group" aria-label="Template actions">
                <button
                  type="button"
                  className="cfn-panel__toolbar-button"
                  onClick={copyTemplate}
                  aria-label="Copy template"
                  title="Copy template"
                  disabled={!active}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" className="cfn-panel__toolbar-icon">
                    <path d="M16 1H4a2 2 0 0 0-2 2v12h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="cfn-panel__toolbar-button"
                  onClick={downloadTemplate}
                  aria-label="Download template"
                  title="Download template"
                  disabled={!active}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" className="cfn-panel__toolbar-icon">
                    <path d="M5 20h14v2H5v-2zm7-2 6-6h-4V2h-4v10H6l6 6z" />
                  </svg>
                </button>
              </div>
              <div className="cfn-panel__textarea-wrapper">
                <textarea
                  value={active?.template.templateYaml ?? 'Template not ready yet.'}
                  readOnly
                  className="cfn-panel__textarea"
                />
              </div>
              {feedback && <span className="cfn-panel__feedback">{feedback}</span>}
              {active?.template.warnings && active.template.warnings.length > 0 && (
                <ul className="cfn-panel__warnings">
                  {active.template.warnings.map((warning, index) => (
                    <li key={`warning-${index}`}>{warning}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
