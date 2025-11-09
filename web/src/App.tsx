// web/src/App.tsx
// Composes the layout that links chat, diagram editing, and CloudFormation views for the assistant UI.
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChangeEvent as ReactChangeEvent,
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent
} from 'react';
import './App.css';
import './index.css';
import { ChatPanel } from './components/ChatPanel.js';
import { DiagramCanvas } from './components/DiagramCanvas.js';
import { CloudFormationPanel } from './components/CloudFormationPanel.js';
import { useSession } from './hooks/useSession.js';
import { DEFAULT_DIAGRAM_XML } from './constants.js';
import { MAX_SIDEBAR_WIDTH_REM, MIN_SIDEBAR_WIDTH_REM, clampSidebarWidthRem } from './components/layoutSizing.js';

type DragState = {
  startX: number;
  startWidthRem: number;
  baseFontPx: number;
  previousCursor: string;
  previousUserSelect: string;
};

/**
 * Top-level React component that composes chat, diagram, and CloudFormation panels with resizable layout.
 *
 * @returns Fully rendered application shell.
 */
function App() {
  const {
    session,
    diagram,
    config,
    loading,
    sending,
    importing,
    error,
    sendPrompt,
    applyDiagram,
    importArchive,
    traces
  } = useSession();
  const [diagramCollapsed, setDiagramCollapsed] = useState(false);
  const [cfnCollapsed, setCfnCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(42); // in rem
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<DragState | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [exportingSession, setExportingSession] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  /**
   * Keyboard-friendly helper for incrementally adjusting the sidebar width.
   *
   * @param deltaRem - Width delta expressed in rem units.
   */
  const nudgeSidebarWidth = useCallback((deltaRem: number) => {
    setSidebarWidth((current) => clampSidebarWidthRem(current + deltaRem));
  }, []);


  /**
   * Updates the sidebar width while the divider is being dragged with the pointer.
   *
   * @param event - Pointer event emitted during the drag gesture.
   */
  const handlePointerMove = useCallback((event: PointerEvent) => {
    const dragState = dragStateRef.current;
    if (!dragState) {
      return;
    }
    const deltaPx = event.clientX - dragState.startX;
    // Convert pointer movement to rem so resizing stays consistent with responsive typography
    const deltaRem = deltaPx / dragState.baseFontPx;
    const nextWidth = clampSidebarWidthRem(dragState.startWidthRem + deltaRem);
    setSidebarWidth(nextWidth);
  }, []);

  /**
   * Restores document-level cursor/selection state when dragging finishes.
   */
  const endResize = useCallback(() => {
    const dragState = dragStateRef.current;
    if (!dragState) {
      return;
    }
    dragStateRef.current = null;
    document.body.style.cursor = dragState.previousCursor;
    document.body.style.userSelect = dragState.previousUserSelect;
    setDragging(false);
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', endResize);
    window.removeEventListener('pointercancel', endResize);
  }, [handlePointerMove]);

  useEffect(() => {
    return () => {
      endResize();
    };
  }, [endResize]);

  /**
   * Initiates sidebar resizing via pointer drag, capturing the baseline measurements.
   *
   * @param event - Pointer event raised by the drag handle.
   */
  const beginResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (dragStateRef.current) {
        endResize();
      }
      const baseFontPx = parseFloat(window.getComputedStyle(document.documentElement).fontSize || '16');
      dragStateRef.current = {
        startX: event.clientX,
        startWidthRem: sidebarWidth,
        baseFontPx: Number.isFinite(baseFontPx) ? baseFontPx : 16,
        previousCursor: document.body.style.cursor,
        previousUserSelect: document.body.style.userSelect
      };
      document.body.style.cursor = 'col-resize';
      // Prevent text selection and restore cursor once the drag completes
      document.body.style.userSelect = 'none';
      setDragging(true);
      event.currentTarget.focus();
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', endResize);
      window.addEventListener('pointercancel', endResize);
      event.preventDefault();
    },
    [sidebarWidth, handlePointerMove, endResize]
  );

  /**
   * Mirrors the pointer resizing behaviour for keyboard users.
   *
   * @param event - Keyboard event generated while the divider has focus.
   */
  const handleDividerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      switch (event.key) {
        case 'ArrowLeft':
          // Keyboard support mirrors the pointer behaviour for accessibility
          nudgeSidebarWidth(-1);
          event.preventDefault();
          break;
        case 'ArrowRight':
          nudgeSidebarWidth(1);
          event.preventDefault();
          break;
        case 'Home':
          setSidebarWidth(MIN_SIDEBAR_WIDTH_REM);
          event.preventDefault();
          break;
        case 'End':
          setSidebarWidth(MAX_SIDEBAR_WIDTH_REM);
          event.preventDefault();
          break;
        default:
          break;
      }
    },
    [nudgeSidebarWidth]
  );

  const sidebarStyle = {
    '--sidebar-width': `${sidebarWidth}rem`
  } as CSSProperties;

  const hasTemplates = (session?.cloudFormationFiles?.length ?? 0) > 0;
  const hasDiagramContent = Boolean(
    session?.diagram?.xml && session.diagram.xml.trim().length > 0 && session.diagram.xml.trim() !== DEFAULT_DIAGRAM_XML.trim()
  );
  const canDownload = Boolean(session && (hasTemplates || hasDiagramContent));
  const canExportSession = Boolean(session);

  const handleDownloadArchive = useCallback(async () => {
    if (!session || downloading) {
      return;
    }
    setDownloadError(null);
    setDownloading(true);
    try {
      const response = await fetch(`/api/export/${session.id}/archive`);
      if (!response.ok) {
        const raw = await response.text();
        let message = raw || 'Download failed.';
        try {
          const data = JSON.parse(raw);
          if (data && typeof data.message === 'string') {
            message = data.message;
          }
        } catch {
          // ignore JSON parse errors
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `session-${session.id}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Archive download failed', err);
      setDownloadError(err instanceof Error ? err.message : 'Download failed. Please try again.');
      setTimeout(() => setDownloadError(null), 4000);
    } finally {
      setDownloading(false);
    }
  }, [session, downloading]);

  const handleExportSession = useCallback(async () => {
    if (!session || exportingSession) {
      return;
    }
    setExportError(null);
    setExportingSession(true);
    try {
      const response = await fetch(`/api/export/${session.id}/session`);
      if (!response.ok) {
        const raw = await response.text();
        let message = raw || 'Export failed.';
        try {
          const data = JSON.parse(raw);
          if (data && typeof data.message === 'string') {
            message = data.message;
          }
        } catch {
          // ignore JSON parse errors
        }
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `session-${session.id}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Session export failed', err);
      setExportError(err instanceof Error ? err.message : 'Export failed. Please try again.');
      setTimeout(() => setExportError(null), 4000);
    } finally {
      setExportingSession(false);
    }
  }, [session, exportingSession]);

  /**
   * Initiates the hidden file input so users can pick an archive to import.
   */
  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  /**
   * Processes the selected archive file and restores the session state through the hook.
   *
   * @param event - Change event emitted by the hidden file input.
   */
  const handleImportChange = useCallback(
    async (event: ReactChangeEvent<HTMLInputElement>) => {
      const fileList = event.target.files;
      if (!fileList || fileList.length === 0) {
        return;
      }
      const file = fileList[0];
      setImportError(null);
      try {
        await importArchive(file);
      } catch (err) {
        console.error('Session import failed', err);
        setImportError(err instanceof Error ? err.message : 'Import failed. Please try again.');
        setTimeout(() => setImportError(null), 4000);
      } finally {
        event.target.value = '';
      }
    },
    [importArchive]
  );

  if (loading) {
    return (
      <main className="app app--loading">
        <p>Setting up your architecture workspace…</p>
      </main>
    );
  }

  return (
    <main className="app">
      <header className="app__topbar">
        <h1 className="app__brand">OpenAI Arch Assistant</h1>
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip"
          className="app__file-input"
          onChange={handleImportChange}
          aria-hidden="true"
        />
        <div className="app__topbar-actions">
          {(downloadError || exportError || importError) && (
            <span className="app__topbar-message">{downloadError ?? exportError ?? importError}</span>
          )}
          {(sending || importing || exportingSession) && (
            <span className="app__topbar-status">
              {importing ? 'Importing…' : exportingSession ? 'Exporting…' : 'Working…'}
            </span>
          )}
          <button
            type="button"
            className="app__download-button"
            onClick={handleImportClick}
            disabled={importing}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="app__download-icon"
            >
              <path d="M19 3h-4V1H9v2H5a2 2 0 0 0-2 2v4h2V5h14v4h2V5a2 2 0 0 0-2-2zm-7 4-6 6h4v8h4v-8h4l-6-6z" />
            </svg>
            <span>{importing ? 'Importing…' : 'Import Session'}</span>
          </button>
          <button
            type="button"
            className="app__download-button"
            onClick={handleExportSession}
            disabled={!canExportSession || exportingSession}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="app__download-icon"
            >
              <path d="M5 20h14v2H5v-2zm7-6 6-6h-4V2h-4v6H6l6 6z" />
            </svg>
            <span>{exportingSession ? 'Preparing…' : 'Export Session'}</span>
          </button>
          <button
            type="button"
            className="app__download-button"
            onClick={handleDownloadArchive}
            disabled={!canDownload || downloading}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="app__download-icon"
            >
              <path d="M5 20h14v2H5v-2zm7-2 6-6h-4V2h-4v10H6l6 6z" />
            </svg>
            <span>{downloading ? 'Preparing…' : 'Download Files'}</span>
          </button>
        </div>
      </header>
      <div className="app__main">
        <aside className="app__sidebar" style={sidebarStyle}>
          <ChatPanel
            history={session?.history ?? []}
            sending={sending}
            error={error}
            onSend={sendPrompt}
            config={config}
            traces={traces}
            plan={session?.plan ?? null}
          />
        </aside>
        <div
          className={`app__divider${dragging ? ' app__divider--dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-valuemin={MIN_SIDEBAR_WIDTH_REM}
          aria-valuemax={MAX_SIDEBAR_WIDTH_REM}
          aria-valuenow={Math.round(sidebarWidth)}
          aria-label="Resize chat panel"
          title="Drag to resize chat panel"
          tabIndex={0}
          onPointerDown={beginResize}
          onKeyDown={handleDividerKeyDown}
        />
        <section className="app__content">
          <div className="app__content-inner">
            <DiagramCanvas
              diagram={diagram}
              onChange={applyDiagram}
              collapsed={diagramCollapsed}
              onToggle={() => setDiagramCollapsed((value) => !value)}
            />
            <CloudFormationPanel
              templates={session?.cloudFormationFiles ?? []}
              collapsed={cfnCollapsed}
              onToggle={() => setCfnCollapsed((value) => !value)}
            />
          </div>
        </section>
      </div>
    </main>
  );
}

export default App;
