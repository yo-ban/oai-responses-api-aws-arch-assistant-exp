// server/test/exportRoutes.test.ts
// Validates session export/import endpoints so diagrams, templates, and metadata round-trip correctly.
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Buffer } from 'node:buffer';
import JSZip from 'jszip';
import { buildServer } from '../src/server.js';
import { sessionStore, DEFAULT_DIAGRAM_XML } from '../src/services/sessionStore.js';
import { AppConfig } from '../src/config.js';

const testConfig: AppConfig = {
  port: 0,
  openai: {
    apiKey: 'test-key',
    model: 'o4-mini',
    maxOutputTokens: 800,
    reasoningEffort: 'medium',
    storeResponses: false,
    supportsTemperature: false
  },
  logger: {
    level: 'silent',
    file: resolve(tmpdir(), 'openai-arch-assistant-export-test.log')
  }
};

describe('export routes', () => {
  let app: FastifyInstance | undefined;

  beforeEach(() => {
    sessionStore.clear();
    const built = buildServer(testConfig);
    app = built.app;
  });

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  const createArchiveFormData = (buffer: Buffer) => {
    const boundary = `----openarch-${Date.now()}`;
    const header = Buffer.from(
      `--${boundary}\r\n` +
        'Content-Disposition: form-data; name="archive"; filename="session.zip"\r\n' +
        'Content-Type: application/zip\r\n\r\n'
    );
    const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
    const payload = Buffer.concat([header, buffer, footer]);
    return { boundary, payload };
  };

  it('serves a zip archive containing the diagram and templates', async () => {
    const session = sessionStore.create();
    session.diagram = {
      ...session.diagram,
      xml: DEFAULT_DIAGRAM_XML.replace('Initial', 'main')
    };
    session.cloudFormationFiles = [
      {
        name: 'app.yaml',
        template: {
          templateYaml: 'Resources:\n  App: {}',
          resourceCount: 1,
          warnings: []
        },
        updatedAt: new Date()
      }
    ];
    sessionStore.save(session);

    const response = await app!.inject({ method: 'GET', url: `/api/export/${session.id}/archive` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/zip');
    expect(response.headers['content-disposition']).toContain(`session-${session.id}`);

    const payload = response.rawPayload as Buffer;
    const zip = await JSZip.loadAsync(payload);
    const files = Object.keys(zip.files);
    expect(files).toContain('diagram.drawio');
    expect(files).toContain('templates/app.yaml');
    const templateText = await zip.file('templates/app.yaml')!.async('string');
    expect(templateText).toContain('Resources:');
    expect(files).not.toContain('session.json');
  });

  it('exports a full session archive with manifest data', async () => {
    const session = sessionStore.create();
    session.diagram = {
      ...session.diagram,
      xml: DEFAULT_DIAGRAM_XML.replace('Initial', 'full-export')
    };
    session.cloudFormationFiles = [
      {
        name: 'app.yaml',
        template: {
          templateYaml: 'Resources:\n  App: {}',
          resourceCount: 1,
          warnings: []
        },
        updatedAt: new Date()
      }
    ];
    sessionStore.save(session);

    const response = await app!.inject({ method: 'GET', url: `/api/export/${session.id}/session` });
    expect(response.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(response.rawPayload as Buffer);
    const files = Object.keys(zip.files);
    expect(files).toContain('session.json');
    expect(files).toContain('diagram.drawio');
    expect(files).toContain('templates/app.yaml');
    const manifestText = await zip.file('session.json')!.async('string');
    expect(manifestText).toContain(session.id);
  });

  it('returns 404 for missing sessions', async () => {
    const response = await app!.inject({ method: 'GET', url: '/api/export/missing-session/archive' });
    expect(response.statusCode).toBe(404);
  });

  it('returns 400 when no artefacts exist yet', async () => {
    const session = sessionStore.create();
    sessionStore.save(session);

    const response = await app!.inject({ method: 'GET', url: `/api/export/${session.id}/archive` });
    expect(response.statusCode).toBe(400);
  });

  it('imports a session archive and restores it in the store', async () => {
    const original = sessionStore.create();
    original.diagram = {
      ...original.diagram,
      xml: DEFAULT_DIAGRAM_XML.replace('Initial', 'restored')
    };
    sessionStore.save(original);

    const exported = await app!.inject({ method: 'GET', url: `/api/export/${original.id}/session` });
    expect(exported.statusCode).toBe(200);
    const archiveBuffer = exported.rawPayload as Buffer;

    sessionStore.clear();

    const { boundary, payload } = createArchiveFormData(archiveBuffer);
    const response = await app!.inject({
      method: 'POST',
      url: '/api/import',
      payload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { session: { id: string; diagram: { xml: string } } };
    expect(body.session.diagram.xml).toContain('restored');
    const restored = sessionStore.get(body.session.id);
    expect(restored).toBeDefined();
    expect(restored?.diagram.xml).toContain('restored');
  });

  it('allocates a new session id when importing duplicates', async () => {
    const base = sessionStore.create();
    base.diagram = {
      ...base.diagram,
      xml: DEFAULT_DIAGRAM_XML.replace('Initial', 'duplicate')
    };
    sessionStore.save(base);

    const exported = await app!.inject({ method: 'GET', url: `/api/export/${base.id}/session` });
    expect(exported.statusCode).toBe(200);
    const archiveBuffer = exported.rawPayload as Buffer;

    const { boundary, payload } = createArchiveFormData(archiveBuffer);
    const response = await app!.inject({
      method: 'POST',
      url: '/api/import',
      payload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { session: { id: string } };
    expect(body.session.id).not.toBe(base.id);
  });

  it('rejects archives missing a manifest', async () => {
    const zip = new JSZip();
    zip.file('diagram.drawio', '<xml />');
    const payloadBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    const { boundary, payload } = createArchiveFormData(payloadBuffer);

    const response = await app!.inject({
      method: 'POST',
      url: '/api/import',
      payload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('session.json');
  });
});
