// web/src/components/DiagramCanvas.tsx
// Embeds the diagrams.net editor via react-drawio and syncs Drawio XML changes back to React state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Diagram } from '@openarch/schema';
import { DrawIoEmbed, type DrawIoEmbedRef, type EventAutoSave, type EventLoad, type EventSave, type UrlParameters } from 'react-drawio';
import { normaliseXml, prepareXmlForPersist } from './diagramHelpers.js';

export type DiagramCanvasProps = {
  diagram: Diagram | null;
  onChange: (diagram: Diagram) => void;
  collapsed: boolean;
  onToggle: () => void;
};

const DRAWIO_URL_PARAMETERS: UrlParameters = {
  ui: 'min',
  spin: true,
  noSaveBtn: true,
  noExitBtn: true,
  saveAndExit: false, // Save and Exit button is disabled
  keepmodified: true,
  modified: false,
  libraries: true
};

const DRAWIO_CONFIGURATION = {
  defaultLibraries: 'aws4;aws3;aws3d;general;flowchart;basic;arrows2'
};

/**
 * Embeds Draw.io and synchronises diagram XML between the iframe and React state.
 *
 * @param diagram - Current diagram payload from the session.
 * @param onChange - Callback fired when a new XML snapshot is ready to persist.
 * @param collapsed - Whether the panel is currently hidden.
 * @param onToggle - Handler to collapse/expand the panel.
 */
export const DiagramCanvas = ({ diagram, onChange, collapsed, onToggle }: DiagramCanvasProps) => {
  const drawioRef = useRef<DrawIoEmbedRef | null>(null);
  const lastCommittedXmlRef = useRef<string>('');
  const onChangeRef = useRef(onChange);
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');

  onChangeRef.current = onChange;

  /**
   * Persists autosave/save events while avoiding redundant updates from Draw.io.
   *
   * @param rawXml - XML provided by Draw.io callbacks.
   */
  const applyDiagramUpdate = useCallback((rawXml: string | undefined | null) => {
    const nextXml = prepareXmlForPersist(lastCommittedXmlRef.current, rawXml);
    if (!nextXml) {
      return;
    }
    lastCommittedXmlRef.current = nextXml;
    onChangeRef.current({ xml: nextXml, updatedAt: new Date() });
    drawioRef.current?.status({ message: 'saved', modified: false });
  }, []);

  /**
   * Marks the iframe ready and seeds the last committed XML once Draw.io finishes loading.
   *
   * @param event - Draw.io load event containing the initial XML.
   */
  const handleLoad = useCallback((event: EventLoad) => {
    setStatus('ready');
    const trimmed = normaliseXml(event.xml);
    if (trimmed) {
      lastCommittedXmlRef.current = trimmed;
    }
  }, []);

  /**
   * Draw.io autosave events fire frequently; forward through the shared update helper.
   *
   * @param event - Autosave event emitted by Draw.io.
   */
  const handleAutoSave = useCallback(
    (event: EventAutoSave) => {
      applyDiagramUpdate(event.xml);
    },
    [applyDiagramUpdate]
  );

  /**
   * Manual save events reuse the same path to keep logic consolidated.
   *
   * @param event - Save event emitted by Draw.io.
   */
  const handleSave = useCallback(
    (event: EventSave) => {
      applyDiagramUpdate(event.xml);
    },
    [applyDiagramUpdate]
  );

  useEffect(() => {
    if (!diagram?.xml) {
      lastCommittedXmlRef.current = '';
      return;
    }
    const incomingXml = normaliseXml(diagram.xml);
    if (!incomingXml) {
      return;
    }
    if (incomingXml === lastCommittedXmlRef.current) {
      return;
    }
    lastCommittedXmlRef.current = incomingXml;
    if (collapsed || status !== 'ready') {
      return;
    }
    // Reload the editor when a remote update arrives while the iframe is active
    drawioRef.current?.load({ xml: incomingXml, autosave: true });
  }, [diagram?.xml, status, collapsed]);

  useEffect(() => {
    if (!collapsed && !drawioRef.current) {
      setStatus('loading');
    }
  }, [collapsed]);

  // Provides quick diagnostics for the header (character count and last update time).
  const diagramStats = useMemo(() => {
    const length = normaliseXml(diagram?.xml).length;
    return {
      characters: length,
      updatedAt: diagram?.updatedAt ? new Date(diagram.updatedAt).toLocaleString() : undefined
    };
  }, [diagram]);

  return (
    <section className={`diagram-panel${collapsed ? ' diagram-panel--collapsed' : ''}`}>
      <header className="diagram-panel__header">
        <button
          type="button"
          className="diagram-panel__header-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
        >
          <div className="diagram-panel__header-left">
            <h2>Diagram</h2>
            <span>
              {collapsed ? 'Hidden' : status === 'loading' ? 'Embedding editor…' : 'Drawio ready'}
              {diagramStats.updatedAt ? ` · Updated ${diagramStats.updatedAt}` : ''}
              {` · ${diagramStats.characters} chars`}
            </span>
          </div>
          <span className="diagram-panel__header-indicator" aria-hidden>
            {collapsed ? 'Expand' : 'Collapse'}
          </span>
        </button>
      </header>
      {!collapsed && (
        <div className="diagram-panel__canvas">
          <DrawIoEmbed
            ref={drawioRef}
            xml={diagram?.xml ?? ''}
            autosave
            configuration={DRAWIO_CONFIGURATION}
            urlParameters={DRAWIO_URL_PARAMETERS}
            onLoad={handleLoad}
            onAutoSave={handleAutoSave}
            onSave={handleSave}
          />
        </div>
      )}
    </section>
  );
};
