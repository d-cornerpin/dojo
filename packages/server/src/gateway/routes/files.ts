// The Files page's list: what the viewed agent made or showed, newest first. `shared_files` is the
// one registry of those files, so this only reads it; the download door stays in `upload.ts`.

import fs from 'node:fs';
import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { canvasMayRead } from '../../services/canvas-html.js';
import { LINK_COPIES_DIR } from '../../services/public-share.js';
import { createLogger } from '../../logger.js';

const logger = createLogger('files-routes');

const filesRouter = new Hono();

// GET /:agentId: the agent's files, newest first, the newest 200. A row whose file is gone from
// disk or that the canvas may not read is not offered.
filesRouter.get('/:agentId', (c) => {
  const agentId = c.req.param('agentId');

  let files: { id: string; filename: string; mimeType: string; size: number; path: string; createdAt: string }[];
  try {
    const db = getDb();
    const agent = db.prepare('SELECT id FROM agents WHERE id = ?').get(agentId);
    if (!agent) return c.json({ ok: false, error: 'Agent not found' }, 404);

    // One row per path: the bare columns come from the newest row of each path.
    const rows = db.prepare(`
      SELECT id, filename, mime_type AS mimeType, size, file_path AS path, MAX(created_at) AS createdAt
      FROM shared_files WHERE agent_id = ? AND instr(file_path, ?) = 0
      GROUP BY file_path ORDER BY createdAt DESC LIMIT 200
    `).all(agentId, LINK_COPIES_DIR) as typeof files;
    files = rows.filter((row) => fs.existsSync(row.path) && canvasMayRead(row.path));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to load the files list', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }

  return c.json({ ok: true, data: { files } });
});

export { filesRouter };
