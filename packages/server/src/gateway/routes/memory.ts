import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { estimateTokens } from '../../memory/budget.js';
import { getSummary, getSummariesByAgent, updateSummaryContent, purgeSummary, keepFromRebuild, type Summary } from '../../memory/dag.js';
import { checkAndCompact } from '../../memory/compaction.js';
import { agentTurnWindow } from '../../router/router-window.js';
import { generateBriefing, updateBriefing } from '../../memory/briefing.js';
import { searchMemoryRows } from '../../memory/retrieval.js';
import { getEmbeddingStatus, refreshEmbedding } from '../../memory/embeddings.js';
import { vectorSearch } from '../../memory/vector-search.js';
import { taskScope, projectScope, msToText } from '../../work/tracker-view.js';
import { detachChildren } from '../../work/tracker-store.js';
import { deleteTrackerRow } from '../../work/call-off.js';
import { broadcastTaskSettled } from '../../tracker/schema.js';
import { deleteEntry } from '../../vault/store.js';
import { findUnreadArchiveMessages, removeArchiveMessage } from '../../vault/archive-store.js';
import { routeFailure } from './route-failure.js';
import type { SearchResultsResponse, SummaryDetail } from '@dojo/shared';

const logger = createLogger('memory-routes');
export const memoryRouter = new Hono();

// A summary as the detail panel draws it: the row and its links.
function summaryDetail(summary: Summary): SummaryDetail {
  const db = getDb();
  const ids = (sql: string): string[] => db.prepare(sql).pluck().all(summary.id) as string[];
  return {
    ...summary,
    // The summaries this one was condensed from, those that condensed it, and its source messages.
    parentIds: ids('SELECT parent_id FROM summary_parents WHERE summary_id = ?'),
    childIds: ids('SELECT summary_id FROM summary_parents WHERE parent_id = ?'),
    sourceMessageIds: ids('SELECT message_id FROM summary_messages WHERE summary_id = ?'),
  };
}

// GET /:agentId/dag: query summaries and links
memoryRouter.get('/:agentId/dag', (c) => {
  const agentId = c.req.param('agentId');

  try {
    const summaries = getSummariesByAgent(agentId);

    // Query parent links for all summaries
    const db = getDb();
    const summaryIds = summaries.map(s => s.id);
    const links: Array<{ summaryId: string; parentIds: string[] }> = [];

    if (summaryIds.length > 0) {
      const placeholders = summaryIds.map(() => '?').join(',');
      const rows = db.prepare(
        `SELECT summary_id, parent_id FROM summary_parents WHERE summary_id IN (${placeholders})`,
      ).all(...summaryIds) as Array<{ summary_id: string; parent_id: string }>;

      // Group by summary_id
      const linkMap = new Map<string, string[]>();
      for (const row of rows) {
        const existing = linkMap.get(row.summary_id);
        if (existing) {
          existing.push(row.parent_id);
        } else {
          linkMap.set(row.summary_id, [row.parent_id]);
        }
      }

      for (const [summaryId, parentIds] of linkMap) {
        links.push({ summaryId, parentIds });
      }
    }

    return c.json({ ok: true, data: { summaries, links } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to fetch DAG', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /:agentId/summary/:summaryId: full summary detail
memoryRouter.get('/:agentId/summary/:summaryId', (c) => {
  const agentId = c.req.param('agentId');
  const summaryId = c.req.param('summaryId');

  try {
    const summary = getSummary(summaryId);
    if (!summary) {
      return c.json({ ok: false, error: 'Summary not found' }, 404);
    }

    if (summary.agentId !== agentId) {
      return c.json({ ok: false, error: 'Summary does not belong to this agent' }, 403);
    }

    return c.json({ ok: true, data: summaryDetail(summary) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to fetch summary detail', { summaryId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// DELETE /:agentId/summary/:summaryId: remove a summary's words for good; its place stays so it is not written again
memoryRouter.delete('/:agentId/summary/:summaryId', (c) => {
  const agentId = c.req.param('agentId');
  const summaryId = c.req.param('summaryId');

  try {
    const summary = getSummary(summaryId);
    if (!summary) {
      return c.json({ ok: false, error: 'Summary not found' }, 404);
    }

    if (summary.agentId !== agentId) {
      return c.json({ ok: false, error: 'Summary does not belong to this agent' }, 403);
    }

    purgeSummary(summaryId);
    return c.json({ ok: true, data: { deleted: summaryId } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to delete summary', { summaryId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// PUT /:agentId/summary/:summaryId: edit summary content
memoryRouter.put('/:agentId/summary/:summaryId', async (c) => {
  const agentId = c.req.param('agentId');
  const summaryId = c.req.param('summaryId');

  try {
    const body = await c.req.json<{ content: string }>();
    if (!body.content || typeof body.content !== 'string') {
      return c.json({ ok: false, error: 'Missing or invalid content field' }, 400);
    }

    const summary = getSummary(summaryId);
    if (!summary) {
      return c.json({ ok: false, error: 'Summary not found' }, 404);
    }

    if (summary.agentId !== agentId) {
      return c.json({ ok: false, error: 'Summary does not belong to this agent' }, 403);
    }

    const tokenCount = estimateTokens(body.content);
    updateSummaryContent(summaryId, body.content, tokenCount);
    keepFromRebuild(summaryId);
    // The search by meaning holds the old words until its vector is remade.
    refreshEmbedding('summary', summaryId, agentId, body.content);

    return c.json({ ok: true, data: summaryDetail(getSummary(summaryId)!) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to update summary', { summaryId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /:agentId/search: search memory by its words
memoryRouter.get('/:agentId/search', async (c) => {
  const agentId = c.req.param('agentId');
  const q = c.req.query('q');
  const scope = c.req.query('scope');
  const limitParam = c.req.query('limit');

  if (!q) {
    return c.json({ ok: false, error: 'Missing query parameter: q' }, 400);
  }

  try {
    const data: SearchResultsResponse = await searchMemoryRows(agentId, {
      query: q,
      scope: scope === 'messages' || scope === 'summaries' ? scope : 'both',
      limit: limitParam ? parseInt(limitParam, 10) || undefined : undefined,
    });

    return c.json({ ok: true, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Memory search failed', { agentId, queryChars: q.length, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /:agentId/briefing: get latest briefing
memoryRouter.get('/:agentId/briefing', (c) => {
  const agentId = c.req.param('agentId');

  try {
    const db = getDb();
    const row = db.prepare(`
      SELECT id, agent_id, content, token_count, generated_at, manual_edits FROM briefings
      WHERE agent_id = ?
      ORDER BY generated_at DESC
      LIMIT 1
    `).get(agentId) as { id: string; agent_id: string; content: string; token_count: number; generated_at: string; manual_edits: string | null } | undefined;

    // "None yet" is a successful empty answer, so a page can tell it apart from a failed read.
    if (!row) {
      return c.json({ ok: true, data: null });
    }

    const briefing = {
      id: row.id,
      agentId: row.agent_id,
      content: row.content,
      tokenCount: row.token_count,
      generatedAt: row.generated_at,
      editedByOwner: row.manual_edits != null,
    };

    return c.json({ ok: true, data: briefing });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to fetch briefing', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// PUT /:agentId/briefing: edit briefing
memoryRouter.put('/:agentId/briefing', async (c) => {
  const agentId = c.req.param('agentId');

  try {
    const body = await c.req.json<{ content: string; baseContent?: string }>();
    if (!body.content || typeof body.content !== 'string') {
      return c.json({ ok: false, error: 'Missing or invalid content field' }, 400);
    }

    const agent = getDb().prepare('SELECT model_id FROM agents WHERE id = ?').get(agentId);
    if (!agent) {
      return c.json({ ok: false, error: 'Agent not found' }, 404);
    }

    // An edit sends the text it was built on; if the stored text differs, it is refused.
    if (typeof body.baseContent === 'string') {
      const latest = getDb().prepare('SELECT content FROM briefings WHERE agent_id = ? ORDER BY generated_at DESC LIMIT 1').get(agentId) as { content: string } | undefined;
      if (latest && latest.content !== body.baseContent) {
        return c.json({ ok: false, error: 'This briefing changed since you loaded it, so your edit was not saved.' }, 409);
      }
    }

    updateBriefing(agentId, body.content);
    return c.json({ ok: true, data: { updated: true } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to update briefing', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /:agentId/briefing/regenerate: regenerate briefing
memoryRouter.post('/:agentId/briefing/regenerate', async (c) => {
  const agentId = c.req.param('agentId');

  try {
    const db = getDb();
    const agent = db.prepare('SELECT model_id FROM agents WHERE id = ?').get(agentId) as { model_id: string | null } | undefined;

    if (!agent) {
      return c.json({ ok: false, error: 'Agent not found' }, 404);
    }

    if (!agent.model_id) {
      return c.json({ ok: false, error: 'Agent has no model configured' }, 400);
    }

    const result = await generateBriefing(agentId, agent.model_id);

    const briefing = {
      id: result.id,
      agentId,
      content: result.content,
      tokenCount: result.tokenCount,
      generatedAt: new Date().toISOString(),
    };

    return c.json({ ok: true, data: briefing });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Failed to regenerate briefing', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /:agentId/compact: trigger manual compaction
memoryRouter.post('/:agentId/compact', async (c) => {
  const agentId = c.req.param('agentId');

  try {
    const db = getDb();
    const agent = db.prepare('SELECT model_id FROM agents WHERE id = ?').get(agentId) as { model_id: string | null } | undefined;

    if (!agent) {
      return c.json({ ok: false, error: 'Agent not found' }, 404);
    }

    if (!agent.model_id) {
      return c.json({ ok: false, error: 'Agent has no model configured' }, 400);
    }

    const contextWindow = agentTurnWindow(agentId, agent.model_id);
    const result = await checkAndCompact(agentId, agent.model_id, contextWindow, { force: true });

    return c.json({
      ok: true,
      data: {
        leafSummariesCreated: result.leafCreated,
        byRunningPass: result.byRunningPass === true,   // a pass already running did it (its counts)
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Manual compaction failed', { agentId, error: msg }, agentId);
    return c.json({ ok: false, error: msg }, 500);
  }
});

// Embedding / vector search routes

// GET /embeddings/status: how many sources hold a vector
memoryRouter.get('/embeddings/status', (c) => {
  try {
    return c.json({ ok: true, data: getEmbeddingStatus() });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 500 });
  }
});

// GET /vector-search: vector similarity search
memoryRouter.get('/vector-search', async (c) => {
  const q = c.req.query('q');
  const agentId = c.req.query('agent_id');
  const limitParam = c.req.query('limit');

  if (!q) {
    return c.json({ ok: false, error: 'Missing query parameter: q' }, 400);
  }

  try {
    const results = await vectorSearch(q, agentId || undefined, {
      limit: limitParam ? parseInt(limitParam, 10) : 10,
    });
    return c.json({ ok: true, data: results });
  } catch (err) {
    return routeFailure(c, logger, err, { status: 500 });
  }
});

// Forensic memory search and purge: operator tools for cleaning up self-reinforcing memory loops.
// The agent's vault_search uses semantic embeddings and is blind to exact substrings, so these routes
// do plain SQL LIKE across every place a stale or wrong string can hide in an agent's state,
// and let the operator bulk-delete the offending rows.

interface ForensicHit {
  kind: 'vault' | 'summary' | 'project' | 'task' | 'scratchpad' | 'archive';
  id: string;
  agentId: string | null;
  title: string | null;
  preview: string;
  createdAt: string | null;
}

/** Every text a task's page shows, so what is found here is what the owner reads there. */
const TASK_SHOWN = `concat_ws(char(10), w.title, w.description, w.goal, w.result, w.notes,
  (SELECT group_concat(value, char(10)) FROM json_tree(CASE WHEN json_valid(w.evidence_json) THEN w.evidence_json END)
    WHERE type = 'text'),
  (SELECT group_concat(concat_ws(char(10), json_extract(e.payload, '$.note'), json_extract(e.payload, '$.reason'),
            json_extract(e.payload, '$.action_taken')), char(10))
     FROM work_events e WHERE e.work_id = w.id AND json_valid(e.payload)))`;

/** The typed % and _ are themselves, not wildcards: this list is made for permanent deletion. */
const likeWords = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** True while the item still holds the searched words. An unread archive copy is never rewritten, and
 *  removing one already gone says so itself. */
function stillHolds(kind: ForensicHit['kind'], id: string, like: string): boolean {
  const from = {
    vault: `vault_entries WHERE id = @id AND content LIKE @like ESCAPE '\\'`,
    summary: `summaries WHERE id = @id AND content LIKE @like ESCAPE '\\'`,
    project: `work p WHERE p.id = @id AND (p.title LIKE @like ESCAPE '\\' OR p.description LIKE @like ESCAPE '\\')`,
    task: `work w WHERE w.id = @id AND ${TASK_SHOWN} LIKE @like ESCAPE '\\'`,
    scratchpad: `agents WHERE id = @id AND json_extract(config, '$.scratchpad') LIKE @like ESCAPE '\\'`,
    archive: null,
  }[kind];
  return !from || getDb().prepare(`SELECT 1 FROM ${from}`).get({ id, like }) !== undefined;
}

// GET /memory/forensic-search?q=...&limit=...
// Returns matches across vault_entries, summaries, projects, tasks, per-agent scratchpads
// (stored as JSON in agents.config) and the copies inside unread conversation archives. Always
// exact LIKE match, case-insensitive. Pass distinctive strings; a query of "the"
// will return thousands.
memoryRouter.get('/forensic-search', (c) => {
  const q = c.req.query('q')?.trim();
  if (!q) return c.json({ ok: false, error: 'q is required' }, 400);
  if (q.length < 2) return c.json({ ok: false, error: 'q must be at least 2 characters' }, 400);

  const limit = Math.max(1, Math.min(parseInt(c.req.query('limit') ?? '50', 10) || 50, 200));
  const like = likeWords(q);
  const db = getDb();
  const hits: ForensicHit[] = [];

  // Vault entries include obsolete rows so the operator can see what has been soft-deleted.
  const vaultRows = db.prepare(
    `SELECT id, agent_id, type, content, created_at FROM vault_entries
     WHERE content LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?`,
  ).all(like, limit) as Array<{ id: string; agent_id: string; type: string; content: string; created_at: string }>;
  for (const r of vaultRows) {
    hits.push({
      kind: 'vault',
      id: r.id,
      agentId: r.agent_id,
      title: `[${r.type}]`,
      preview: snippetAround(r.content, q),
      createdAt: r.created_at,
    });
  }

  const summaryRows = db.prepare(
    `SELECT id, agent_id, content, created_at FROM summaries
     WHERE content LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?`,
  ).all(like, limit) as Array<{ id: string; agent_id: string; content: string; created_at: string }>;
  for (const r of summaryRows) {
    hits.push({
      kind: 'summary',
      id: r.id,
      agentId: r.agent_id,
      title: null,
      preview: snippetAround(r.content, q),
      createdAt: r.created_at,
    });
  }

  const projectRows = db.prepare(
    `SELECT p.id AS id, p.title AS title, p.description AS description,
            p.requester_id AS created_by, ${msToText('p.opened_at')} AS created_at
       FROM work p
      WHERE ${projectScope('p')} AND (p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')
      ORDER BY p.opened_at DESC LIMIT ?`,
  ).all(like, like, limit) as Array<{ id: string; title: string; description: string | null; created_by: string; created_at: string }>;
  for (const r of projectRows) {
    const haystack = `${r.title}\n${r.description ?? ''}`;
    hits.push({
      kind: 'project',
      id: r.id,
      agentId: r.created_by,
      title: r.title,
      preview: snippetAround(haystack, q),
      createdAt: r.created_at,
    });
  }

  const taskRows = db.prepare(
    `SELECT w.id AS id, w.title AS title, w.agent_id AS assigned_to, ${msToText('w.opened_at')} AS created_at,
            ${TASK_SHOWN} AS shown
       FROM work w
      WHERE ${taskScope('w')} AND shown LIKE ? ESCAPE '\\'
      ORDER BY w.opened_at DESC LIMIT ?`,
  ).all(like, limit) as Array<{ id: string; title: string; shown: string; assigned_to: string | null; created_at: string }>;
  for (const r of taskRows) {
    hits.push({
      kind: 'task',
      id: r.id,
      agentId: r.assigned_to,
      title: r.title,
      preview: snippetAround(r.shown, q),
      createdAt: r.created_at,
    });
  }

  // Scratchpad lives inside agents.config as JSON $.scratchpad. SQLite's
  // json_extract returns NULL when missing or invalid, so the LIKE matches
  // only agents whose scratchpad actually contains the substring.
  const scratchRows = db.prepare(
    `SELECT id, name, json_extract(config, '$.scratchpad') AS scratch
     FROM agents
     WHERE json_extract(config, '$.scratchpad') LIKE ? ESCAPE '\\'`,
  ).all(like) as Array<{ id: string; name: string; scratch: string }>;
  for (const r of scratchRows) {
    hits.push({
      kind: 'scratchpad',
      id: r.id,
      agentId: r.id,
      title: `${r.name} scratchpad`,
      preview: snippetAround(r.scratch, q),
      createdAt: null,
    });
  }

  // Copies the Dreamer has not distilled yet: deleting one keeps the fact from being learned again.
  for (const m of findUnreadArchiveMessages(q, limit)) {
    hits.push({
      kind: 'archive',
      id: `${m.archiveId}:${m.messageId}`,
      agentId: m.agentId,
      title: 'Not yet read by the Dreamer',
      preview: snippetAround(m.content, q),
      createdAt: m.createdAt,
    });
  }

  return c.json({ ok: true, data: { query: q, total: hits.length, hits } });
});

// POST /memory/forensic-purge
// Body: { q, items: [{ kind, id }, ...] }, q being the words the items were found by; an item that no
// longer holds them is left.
// Deletes (or in the case of scratchpad, clears; an archive item removes its one message from the
// unread copy) each item. Returns per-item success/failure so the UI can report partial deletes.
memoryRouter.post('/forensic-purge', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !Array.isArray(body.items) || typeof body.q !== 'string' || body.q.trim().length < 2) {
    return c.json({ ok: false, error: 'the searched words (q) and an items array are required' }, 400);
  }
  const like = likeWords(body.q.trim());
  const items = body.items as Array<{ kind: ForensicHit['kind']; id: string }>;
  const db = getDb();
  const results: Array<{ kind: string; id: string; deleted: boolean; error?: string }> = [];

  // All are judged before any goes: deleting one can take another of the same purge with it.
  const held = items.map(item => stillHolds(item.kind, item.id, like));
  for (const [i, item] of items.entries()) {
    try {
      if (!held[i]) throw new Error('changed since the search');
      switch (item.kind) {
        case 'vault':
          deleteEntry(item.id);
          break;
        case 'summary':
          purgeSummary(item.id);
          break;
        case 'project': {
          // The project's tasks are kept, unfiled, and announced before it goes: an open Tracker drops
          // the tasks still filed under a deleted project.
          const kept = db.prepare('SELECT id FROM work WHERE parent_id = ?').pluck().all(item.id) as string[];
          detachChildren(item.id);
          for (const id of kept) broadcastTaskSettled(id, null);
          deleteTrackerRow(item.id);
          break;
        }
        case 'task':
          deleteTrackerRow(item.id);
          break;
        case 'scratchpad': {
          // Scratchpad purge means "clear $.scratchpad", not "delete agent".
          // SQLite's json_remove on a missing key is a no-op, so this is safe
          // even if the field is already gone.
          db.prepare("UPDATE agents SET config = json_remove(COALESCE(config, '{}'), '$.scratchpad') WHERE id = ?").run(item.id);
          break;
        }
        case 'archive': {
          // The hit id joins the archive id and the message id with one colon.
          const sep = item.id.indexOf(':');
          if (!removeArchiveMessage(item.id.slice(0, sep), item.id.slice(sep + 1))) {
            throw new Error('already read or gone');
          }
          break;
        }
        default:
          throw new Error(`unknown kind: ${item.kind}`);
      }
      results.push({ kind: item.kind, id: item.id, deleted: true });
      logger.info('Forensic purge', { kind: item.kind, id: item.id });
    } catch (err) {
      results.push({
        kind: item.kind,
        id: item.id,
        deleted: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const deleted = results.filter(r => r.deleted).length;
  return c.json({ ok: true, data: { deleted, total: items.length, results } });
});

// Helper: return ~120 chars of content centered on the first match of `q`, with ellipses to mark
// truncation. Falls back to the prefix when the query isn't found, ignoring case (defensive; the
// caller used LIKE so it should be).
function snippetAround(content: string, q: string, radius = 80): string {
  const lower = content.toLowerCase();
  const idx = lower.indexOf(q.toLowerCase());
  if (idx === -1) {
    return content.length > radius * 2 ? content.slice(0, radius * 2) + '…' : content;
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(content.length, idx + q.length + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < content.length ? '…' : '';
  return prefix + content.slice(start, end) + suffix;
}
