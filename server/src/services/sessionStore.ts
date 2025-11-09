// server/src/services/sessionStore.ts
// Maintains in-memory session state so iterative diagram edits survive across chat turns.
import { randomUUID } from 'node:crypto';
import { SessionState, diagramSchema } from '@openarch/schema';

/** Default minimal Draw.io document seeded for every new session. */
export const DEFAULT_DIAGRAM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="openai-arch-assistant" modified="2025-01-01T00:00:00Z" agent="openai-arch-assistant" version="1.0">
  <diagram id="initial" name="Initial">
    <mxGraphModel dx="1024" dy="768" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1200" pageHeight="800" background="#ffffff">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

const emptyDiagram = diagramSchema.parse({
  xml: DEFAULT_DIAGRAM_XML,
  updatedAt: new Date()
});

/**
 * Lightweight in-memory store used by the development server and tests to persist session artefacts across calls.
 */
export class SessionStore {
  private sessions = new Map<string, SessionState>();

  /**
   * Creates a brand-new session with placeholder diagram/template content and registers it in the store.
   *
   * @returns Newly created session ready for agent interactions.
   */
  create(): SessionState {
    const id = randomUUID();
    const session: SessionState = {
      id,
      diagram: emptyDiagram,
      cloudFormationFiles: [],
      history: [],
      plan: null,
      openAi: {}
    };
    // Sessions are kept entirely in-memory; persistence can be swapped later if needed
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Retrieves an existing session by identifier.
   *
   * @param id - Session identifier to look up.
   * @returns Stored session when present, otherwise undefined.
   */
  get(id: string): SessionState | undefined {
    // Each route should guard against undefined to avoid leaking across users
    return this.sessions.get(id);
  }

  /**
   * Persists the provided session snapshot to the store, replacing any previous value.
   *
   * @param session - Session state produced by the agent iteration.
   */
  save(session: SessionState): void {
    // Replace or insert the session snapshot after each agent turn
    this.sessions.set(session.id, session);
  }

  /**
   * Clears all stored sessions; used primarily by test suites to ensure isolation.
   */
  clear(): void {
    // Primarily used in tests to reset global state between cases
    this.sessions.clear();
  }
}

/** Shared singleton session store consumed by routes and tests. */
export const sessionStore = new SessionStore();
