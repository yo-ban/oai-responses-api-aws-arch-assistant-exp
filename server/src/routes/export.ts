// server/src/routes/export.ts
// Provides export/import endpoints so users can persist sessions locally without a backing database.
import { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { randomUUID } from 'node:crypto';
import { sessionStateSchema, SessionState } from '@openarch/schema';
import { sessionStore, DEFAULT_DIAGRAM_XML } from '../services/sessionStore.js';
import { AppConfig, toUiConfig } from '../config.js';

const SESSION_MANIFEST_FILE = 'session.json';
const DIAGRAM_EXPORT_FILE = 'diagram.drawio';
const TEMPLATE_FOLDER = 'templates';

/**
 * Serialises a session into the export archive structure.
 *
 * @param zip - Active JSZip instance under construction.
 * @param session - Session state to persist.
 */
const addSessionManifest = (zip: JSZip, session: SessionState) => {
  zip.file(SESSION_MANIFEST_FILE, JSON.stringify({ session }, null, 2));
};

/**
 * Parses an export archive and returns the validated session snapshot.
 *
 * @param archiveBuffer - Raw archive payload provided by the client.
 * @returns Normalised session ready for storage.
 */
const parseSessionArchive = async (archiveBuffer: Buffer): Promise<SessionState> => {
  if (!archiveBuffer.length) {
    throw new Error('Archive cannot be empty.');
  }

  const zip = await JSZip.loadAsync(archiveBuffer);
  const manifestEntry = zip.file(SESSION_MANIFEST_FILE);
  if (!manifestEntry) {
    throw new Error('Archive is missing session.json manifest.');
  }

  const manifestRaw = await manifestEntry.async('string');
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestRaw);
  } catch (error) {
    throw new Error(`Failed to parse session.json: ${(error as Error).message}`);
  }

  if (manifestJson && typeof manifestJson === 'object' && 'session' in (manifestJson as Record<string, unknown>)) {
    return sessionStateSchema.parse((manifestJson as { session: unknown }).session);
  }

  return sessionStateSchema.parse(manifestJson);
};

/**
 * Registers export endpoints that deliver the raw session payload for backups.
 *
 * @param app - Fastify instance to decorate with export routes.
 */
export const registerExportRoutes = (app: FastifyInstance, config: AppConfig) => {
  app.get('/api/export/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = sessionStore.get(id);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }
    return reply.send({ session });
  });

  app.get('/api/export/:id/archive', async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = sessionStore.get(id);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }

    const diagramXml = session.diagram?.xml ?? '';
    const trimmedDiagram = diagramXml.trim();
    const hasDiagram = trimmedDiagram.length > 0 && trimmedDiagram !== DEFAULT_DIAGRAM_XML.trim();
    const templateFiles = session.cloudFormationFiles ?? [];
    const hasTemplateFiles = templateFiles.length > 0;

    if (!hasDiagram && !hasTemplateFiles) {
      return reply.status(400).send({ message: 'No diagram or templates available to export yet.' });
    }

    const zip = new JSZip();
    if (hasDiagram) {
      zip.file(DIAGRAM_EXPORT_FILE, session.diagram.xml ?? '');
    }

    const templateFolder = zip.folder(TEMPLATE_FOLDER);
    if (templateFiles.length > 0) {
      for (const file of templateFiles) {
        templateFolder?.file(file.name, file.template.templateYaml ?? '');
      }
    }

    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="session-${id}.zip"`)
      .send(archive);
  });

  app.get('/api/export/:id/session', async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = sessionStore.get(id);
    if (!session) {
      return reply.status(404).send({ message: 'Session not found' });
    }

    const zip = new JSZip();
    zip.file(DIAGRAM_EXPORT_FILE, session.diagram.xml ?? '');
    addSessionManifest(zip, session);
    const templateFolder = zip.folder(TEMPLATE_FOLDER);
    for (const file of session.cloudFormationFiles ?? []) {
      templateFolder?.file(file.name, file.template.templateYaml ?? '');
    }

    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="session-${id}.zip"`)
      .send(archive);
  });

  app.post('/api/import', async (request, reply) => {
    try {
      const contentType = request.headers['content-type'] ?? '';
      if (!contentType.includes('multipart/form-data')) {
        return reply.status(400).send({ message: 'Import expects multipart/form-data with a ZIP archive.' });
      }

      const file = await request.file();
      if (!file) {
        return reply.status(400).send({ message: 'Expected multipart form upload named "archive".' });
      }

      if (file.fieldname !== 'archive') {
        return reply.status(400).send({ message: 'Upload field must be named "archive".' });
      }

      const buffer = await file.toBuffer();
      const parsedSession = await parseSessionArchive(buffer);

      const existing = sessionStore.get(parsedSession.id);
      const finalSession = existing
        ? { ...parsedSession, id: randomUUID() }
        : parsedSession;

      sessionStore.save(finalSession);

      return reply.send({
        session: finalSession,
        config: toUiConfig(config)
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Import failed.';
      request.log.warn({ err: error }, 'Session import failed');
      return reply.status(400).send({ message });
    }
  });
};
