// Technique API routes.

import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../../logger.js';
import { createTechnique, getTechnique, getTechniqueDetail, listTechniques, noteTechniqueChanged, updateTechnique, updateTechniqueInstructions, publishTechnique, deleteTechnique, type TechniqueDetail } from '../../techniques/store.js';
import { sameJob, worthALook } from '../../techniques/evidence.js';
import { learningItems } from '../../techniques/learning.js';
import { getVersions, getUsage } from '../../techniques/versioning.js';
import { techniqueSpendUsd } from '../../costs/spend.js';
import { exportTechnique } from '../../techniques/share-export.js';
import { importTechnique } from '../../techniques/share-import.js';
import { routeFailure } from './route-failure.js';
import { insideFolder } from '../../techniques/technique-folder.js';

const logger = createLogger('technique-routes');

const techniquesRouter = new Hono();

/** Names the draft as the owner sees it: a change to its words or its files gives another revision; a use or a pin does not. */
function reviewRevision(d: TechniqueDetail): string {
  return createHash('sha256').update(JSON.stringify([d.id, d.version, d.name, d.description, d.tags, d.instructions, d.files])).digest('hex');
}

// GET /: list techniques
techniquesRouter.get('/', (c) => {
  const state = c.req.query('state') ?? undefined;
  const tag = c.req.query('tag') ?? undefined;
  const search = c.req.query('search') ?? undefined;

  const techniques = listTechniques({ state, tag, search });
  return c.json({ ok: true, data: techniques });
});

// GET /attention: the published techniques the owner may want to look at again, each with the reason
techniquesRouter.get('/attention', (c) => c.json({ ok: true, data: worthALook() }));

// GET /:id: technique detail
techniquesRouter.get('/:id', async (c) => {
  const id = c.req.param('id');
  const detail = getTechniqueDetail(id);
  if (!detail) return c.json({ ok: false, error: 'Technique not found' }, 404);
  if (detail.state !== 'published') Object.assign(detail, { sameJob: await sameJob(id) });
  return c.json({ ok: true, data: detail.learnedFrom ? { ...detail, reviewRevision: reviewRevision(detail), learnedItems: learningItems(detail.learnedFrom) } : detail });
});

// POST /: create technique
techniquesRouter.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body?.name || !body?.displayName || !body?.instructions) {
    return c.json({ ok: false, error: 'name, displayName, and instructions are required' }, 400);
  }

  try {
    // Dashboard-initiated create skips file-reference validation so a draft can be saved and completed
    // later; the trainer-tool path keeps validation on, and export-time validation is the hard backstop.
    const technique = createTechnique({
      name: body.name,
      displayName: body.displayName,
      description: body.description ?? '',
      instructions: body.instructions,
      tags: body.tags ?? [],
      files: body.files,
      validateReferences: false,
      publish: body.publish ?? false,
      authorAgentId: body.authorAgentId,
      authorAgentName: body.authorAgentName,
    });
    return c.json({ ok: true, data: technique }, 201);
  } catch (err) {
    return routeFailure(c, logger, err, { status: 400, message: 'The technique was not saved. Try again.' });
  }
});

// PUT /:id: update technique metadata
techniquesRouter.put('/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ ok: false, error: 'Request body required' }, 400);

  const technique = getTechnique(id);
  if (!technique) return c.json({ ok: false, error: 'Technique not found' }, 404);

  // Accept both `name` and `displayName` (the dashboard sends displayName, agent tools send name).
  const renameTo = (body.displayName ?? body.name) as string | undefined;
  if (body.state === 'published') return c.json({ ok: false, error: 'Publish with POST /techniques/:id/publish.' }, 400);

  try {
    const updated = updateTechnique(id, {
      ...(renameTo !== undefined ? { name: renameTo } : {}),
      description: body.description,
      tags: body.tags,
      enabled: body.enabled,
      pinned: body.pinned,
      state: body.state,
      buildProjectId: body.buildProjectId,
      buildSquadId: body.buildSquadId,
    });
    return c.json({ ok: true, data: updated });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 400, message: 'The change to this technique was not saved. Try again.' });
  }
});

// PUT /:id/instructions: update TECHNIQUE.md
techniquesRouter.put('/:id/instructions', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body?.content) return c.json({ ok: false, error: 'content is required' }, 400);

  const technique = getTechnique(id);
  if (!technique) return c.json({ ok: false, error: 'Technique not found' }, 404);

  // Dashboard-initiated edit skips file-reference validation, as in POST /; export-time check is the
  // backstop.
  const updated = updateTechniqueInstructions(id, body.content, body.changeSummary ?? 'Updated from dashboard', 'dashboard', { validateReferences: false });
  return c.json({ ok: true, data: updated });
});

// POST /:id/publish: publish a technique
techniquesRouter.post('/:id/publish', (c) => {
  try {
    const id = c.req.param('id');
    const draft = getTechniqueDetail(id);
    if (draft?.learnedFrom && draft.state !== 'published' && c.req.header('X-Technique-Review') !== reviewRevision(draft)) {
      return c.json({ ok: false, error: 'Not published: this draft changed since you opened it. Reload to see it.' }, 409);
    }
    const published = publishTechnique(id);
    if (!published) return c.json({ ok: false, error: 'Technique not found' }, 404);
    return c.json({ ok: true, data: published });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 400, message: 'The technique could not be published. Try again.' });
  }
});

// DELETE /:id: delete technique
techniquesRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  const deleted = deleteTechnique(id);
  if (!deleted) return c.json({ ok: false, error: 'Technique not found' }, 404);
  return c.json({ ok: true, data: { id } });
});

// GET /:id/versions: list versions
techniquesRouter.get('/:id/versions', (c) => {
  const id = c.req.param('id');
  const versions = getVersions(id);
  return c.json({ ok: true, data: versions });
});

// POST /:id/versions/:n/restore: make an earlier version's text current as a new version
techniquesRouter.post('/:id/versions/:n/restore', (c) => {
  const id = c.req.param('id');
  const n = c.req.param('n');
  const v = getVersions(id).find(row => row.versionNumber === Number(n));
  if (!v) return c.json({ ok: false, error: 'Version not found' }, 404);
  const updated = updateTechniqueInstructions(id, v.techniqueMd, `Restored version ${n}`, 'dashboard', { validateReferences: false });
  return c.json({ ok: true, data: updated });
});

// GET /:id/usage: usage log
techniquesRouter.get('/:id/usage', (c) => {
  const id = c.req.param('id');
  return c.json({ ok: true, data: { uses: getUsage(id), spentUsd30d: techniqueSpendUsd(id) } });
});

// The path after the route's own /techniques/:id/files/, each segment decoded; null when a segment is not valid percent-encoding.
function requestedFile(url: string): string | null {
  const { pathname } = new URL(url);
  try {
    return pathname.replace(/^.*?\/techniques\/[^/]+\/files\//, '').split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
}

// GET /:id/files/*: read a file
techniquesRouter.get('/:id/files/*', (c) => {
  const id = c.req.param('id');
  const technique = getTechnique(id);
  if (!technique) return c.json({ ok: false, error: 'Technique not found' }, 404);

  const filePath = requestedFile(c.req.url);
  if (filePath === null) return c.json({ ok: false, error: 'File path is not valid' }, 400);
  const fullPath = insideFolder(technique.directoryPath, filePath);
  if (!fullPath) return c.json({ ok: false, error: 'File path is outside the technique folder' }, 400);

  if (!fs.existsSync(fullPath)) return c.json({ ok: false, error: 'File not found' }, 404);

  const content = fs.readFileSync(fullPath, 'utf-8');
  return c.json({ ok: true, data: { path: filePath, content } });
});

// PUT /:id/files/*: write a file
techniquesRouter.put('/:id/files/*', async (c) => {
  const id = c.req.param('id');
  const technique = getTechnique(id);
  if (!technique) return c.json({ ok: false, error: 'Technique not found' }, 404);

  const body = await c.req.json().catch(() => null);
  if (!body?.content && body?.content !== '') return c.json({ ok: false, error: 'content is required' }, 400);

  const filePath = requestedFile(c.req.url);
  if (filePath === null) return c.json({ ok: false, error: 'File path is not valid' }, 400);
  const fullPath = insideFolder(technique.directoryPath, filePath);
  if (!fullPath) return c.json({ ok: false, error: 'File path is outside the technique folder' }, 400);

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, body.content, 'utf-8');
  noteTechniqueChanged(id);

  return c.json({ ok: true, data: { path: filePath } });
});

// POST /import: import a .dojo.zip package (multipart form-data, field: file)
techniquesRouter.post('/import', async (c) => {
  try {
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return c.json({ ok: false, error: 'Missing file. Upload as multipart form-data field "file".' }, 400);
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await importTechnique(buffer);
    return c.json({ ok: true, data: result }, 201);
  } catch (err) {
    return routeFailure(c, logger, err, { status: 400, message: 'The technique was not imported. Try the file again.' });
  }
});

// POST /:id/export: build a shareable .dojo.zip and stream it back. What the package leaves out (files the text names
// that are not in the folder, and links, which are never followed) travels in two headers the dashboard shows as toasts.
techniquesRouter.post('/:id/export', async (c) => {
  const id = c.req.param('id');
  try {
    const { stream, filename, missingFiles, skippedLinks } = await exportTechnique(id);
    const { Readable } = await import('node:stream');
    const webStream = Readable.toWeb(stream) as ReadableStream;

    const headers: Record<string, string> = {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    };
    const leftOut = Object.entries({ 'X-Dojo-Export-Missing-Files': missingFiles, 'X-Dojo-Export-Skipped-Links': skippedLinks })
      .filter(([, paths]) => paths.length > 0);
    // Base64 of JSON keeps a header ASCII-safe; the browser sees one cross-origin only when it is exposed.
    for (const [name, paths] of leftOut) headers[name] = Buffer.from(JSON.stringify(paths), 'utf-8').toString('base64');
    if (leftOut.length > 0) headers['Access-Control-Expose-Headers'] = [...leftOut.map(([name]) => name), 'Content-Disposition'].join(', ');
    return new Response(webStream, { headers });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 400, message: 'The technique could not be exported. Try again.' });
  }
});

export { techniquesRouter };
