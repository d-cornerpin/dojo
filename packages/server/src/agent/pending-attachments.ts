// Files queued via show_to_user (plus canvas-doc and screen chips) that ride the
// agent's next persisted assistant message. A queue, not an assistant row inserted
// mid-tool-loop: that breaks the strict assistant/tool/assistant alternation the
// model expects, invites re-calls of show_to_user, and inflates the chat. The queue
// is durable turn_artifacts ROWS; a drain is an UPDATE of delivered_at, so
// "was this surfaced" is exactly-once durable state. No filename dedup on purpose: delivered_at is the
// once-only guarantee, and a file re-generated in a later turn surfaces again.
import path from 'node:path';
import { statSync } from 'node:fs';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { createLogger } from '../logger.js';
import { turnContext, turnStamp } from './turn-context.js';
import { askIdForMessage } from '../work/store.js';
import type { UploadedFile } from '../gateway/upload-store.js';

const logger = createLogger('pending-attachments');

export interface PendingAttachment extends UploadedFile {
  /** A canvas-viewable document the agent opened in the right dock this turn.
   * The dashboard renders an "Open in canvas" affordance for these (so the
   * user can re-open it from the chat after closing the canvas). */
  openInCanvas?: boolean;
  /** The agent opened the live screen-share viewer this turn. The dashboard
   * renders an "Open screen" chip so the user can re-open it after closing. */
  screenShare?: boolean;
}

function insertArtifact(
  agentId: string,
  kind: 'attachment' | 'canvas' | 'screen',
  att: PendingAttachment,
  caption: string | null,
): void {
  getDb().prepare(`
    INSERT INTO turn_artifacts (id, agent_id, turn_number, kind, path, caption, payload_json, queued_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), datetime('now'))
  `).run(
    uuidv4(),
    agentId,
    turnContext(agentId)?.turnNumber ?? null,
    kind,
    att.path || null,
    caption,
    JSON.stringify(att),
  );
}

export function queuePendingAttachments(
  agentId: string,
  attachments: PendingAttachment[],
  caption?: string,
): void {
  const cap = caption && caption.trim().length > 0 ? caption.trim() : null;
  // All or none, and a failure is thrown: the caller must not say the files are queued. The caption is the batch's first row's.
  withUnit(() => attachments.forEach((att, i) => insertArtifact(agentId, 'attachment', att, i === 0 ? cap : null)));
}

const UNDELIVERED = "agent_id = @agentId AND delivered_at IS NULL AND kind NOT IN ('link', 'shown')";
/** The row's turn worked a job or request `w` for which `which` holds, by that work's own record of its turns. */
const TURN_WORKED = (which: string): string => `EXISTS (SELECT 1 FROM work w JOIN work_events e ON e.work_id = w.id AND e.kind = 'claim_turn'
  WHERE ${which} AND json_extract(e.payload, '$.turn_number') = turn_artifacts.turn_number)`;
/** What the running turn's reply may take: its own rows, and those of an earlier turn of its job or its request. */
const MINE = `(turn_number IS @turn OR ${TURN_WORKED('w.agent_id = @agentId AND w.id IN (@job, @ask)')})`;
function mine(agentId: string): { agentId: string; turn: number | null; job: string | null; ask: string | null } {
  const ctx = turnContext(agentId);
  return { agentId, turn: ctx?.turnNumber ?? null, job: ctx?.servedJob ?? null, ask: ctx?.root?.kind === 'ask' ? askIdForMessage(ctx.root.id) : null };
}

/** Queue an "open in canvas" document reference onto the next assistant message,
 *  deduped by path so repeated edits in one turn don't stack chips. */
export function queueCanvasDoc(agentId: string, att: PendingAttachment): void {
  try {
    const dup = getDb().prepare(
      `SELECT 1 FROM turn_artifacts
        WHERE ${UNDELIVERED} AND ${MINE} AND kind = 'canvas' AND path = @path LIMIT 1`,
    ).get({ ...mine(agentId), path: att.path });
    if (dup) return;
    insertArtifact(agentId, 'canvas', att, null);
  } catch (err) {
    logger.warn('queueCanvasDoc failed (chip will not surface)', {
      agentId, path: att.path, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}

/** Queue one "Open screen" chip (deduped, one undelivered at a time) so the user
 *  can re-open the live viewer after closing. No file; just the screenShare flag. */
export function queueScreenChip(agentId: string): void {
  try {
    const dup = getDb().prepare(
      `SELECT 1 FROM turn_artifacts
        WHERE ${UNDELIVERED} AND ${MINE} AND kind = 'screen' LIMIT 1`,
    ).get(mine(agentId));
    if (dup) return;
    insertArtifact(agentId, 'screen', {
      fileId: 'screen', filename: 'Screen', mimeType: 'application/x-dojo-screen',
      size: 0, path: '__screen__', category: 'unknown', screenShare: true,
    }, null);
  } catch (err) {
    logger.warn('queueScreenChip failed (chip will not surface)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}

interface ArtifactRow { id: string; caption: string | null; payload_json: string | null; turn_number: number | null }

/** The undelivered rows this turn's reply may take (or, `abandoned`, those no reply can take any more: another turn's
 *  that worked no job or request still open), oldest first, marked delivered atomically. */
function drainRows(agentId: string, abandoned = false): ArtifactRow[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT id, caption, payload_json, turn_number FROM turn_artifacts
      WHERE ${UNDELIVERED} AND ${abandoned ? `turn_number IS NOT @turn AND NOT ${TURN_WORKED("w.agent_id = @agentId AND w.kind IN ('ask', 'task') AND w.state NOT IN ('done', 'failed', 'abandoned')")}` : MINE}
      ORDER BY queued_at ASC, rowid ASC`,
  ).all(mine(agentId)) as ArtifactRow[];
  if (rows.length === 0) return [];
  const mark = db.prepare(
    "UPDATE turn_artifacts SET delivered_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND delivered_at IS NULL",
  );
  const txn = db.transaction(() => { for (const r of rows) mark.run(r.id); });
  txn();
  return rows;
}

function rowsToAttachments(rows: ArtifactRow[]): PendingAttachment[] {
  const out: PendingAttachment[] = [];
  for (const r of rows) {
    if (!r.payload_json) continue;
    try { out.push(JSON.parse(r.payload_json) as PendingAttachment); } catch { /* skip a corrupt row */ }
  }
  return out;
}

export function drainPendingAttachments(agentId: string): PendingAttachment[] {
  try {
    return rowsToAttachments(drainRows(agentId));
  } catch (err) {
    logger.warn('drainPendingAttachments failed (returning empty; rows stay undelivered for the next drain)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return [];
  }
}

/** Files with the captions captured from show_to_user, and the turn that queued them. */
export interface QueuedFiles { turnNumber: number | null; attachments: PendingAttachment[]; captions: string[] }
const queuedFiles = (rows: ArtifactRow[]): QueuedFiles => ({
  turnNumber: rows[0]?.turn_number ?? null,
  attachments: rowsToAttachments(rows),
  captions: rows.map((r) => r.caption).filter((c): c is string => !!c && c.trim().length > 0),
});

/** Drain attachments AND captions; the end-of-turn surfacing paths call this when the model finished without
 *  terminal text. */
export function drainPendingAttachmentsWithCaptions(agentId: string): QueuedFiles {
  try {
    return queuedFiles(drainRows(agentId));
  } catch (err) {
    logger.warn('drainPendingAttachmentsWithCaptions failed (returning empty; rows stay undelivered)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return queuedFiles([]);
  }
}

/** Drain the files no reply can take any more, one entry for each turn that queued them. */
export function drainAbandonedAttachments(agentId: string): QueuedFiles[] {
  const rows = drainRows(agentId, true);
  return [...new Set(rows.map((r) => r.turn_number))].map((n) => queuedFiles(rows.filter((r) => r.turn_number === n)));
}

// Link artifacts: a written file (no url yet) or a shared one, recorded at the source so the
// finalize backstop reads rows, not tool-result prose. kind='shown' is a file the owner saw in the canvas, or a
// presentation made on this Mac, read only by Activity. Both kinds are excluded from the drains.
export function queueLinkArtifact(agentId: string, filePath: string, link: { url: string } | { size: number }, kind: 'link' | 'shown' = 'link'): void {
  try {
    getDb().prepare(`
      INSERT INTO turn_artifacts (id, agent_id, turn_number, kind, path, caption, payload_json, queued_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, datetime('now'), datetime('now'), datetime('now'))
    `).run(uuidv4(), agentId, turnStamp(agentId).turnNumber, kind, filePath, JSON.stringify(link));
  } catch (err) {
    logger.warn('queueLinkArtifact failed (backstop will not see this file)', {
      agentId, path: filePath, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}

function linkOf(json: string | null): { url?: string; size?: number } {
  try { return JSON.parse(json ?? '{}'); } catch { return {}; }
}

/** This turn's undelivered link artifacts, marked delivered atomically. */
export function drainTurnLinkArtifacts(agentId: string, turnNumber: number): Array<{ url: string | null; size: number; path: string | null }> {
  try {
    const db = getDb();
    const rows = db.prepare(
      `SELECT id, path, payload_json FROM turn_artifacts
        WHERE agent_id = ? AND kind = 'link' AND turn_number = ? AND delivered_at IS NULL
        ORDER BY queued_at ASC, rowid ASC`,
    ).all(agentId, turnNumber) as Array<{ id: string; path: string | null; payload_json: string | null }>;
    if (rows.length === 0) return [];
    const mark = db.prepare("UPDATE turn_artifacts SET delivered_at = datetime('now'), updated_at = datetime('now') WHERE id = ?");
    const txn = db.transaction(() => { for (const r of rows) mark.run(r.id); });
    txn();
    return rows.map((r) => { const l = linkOf(r.payload_json); return { url: l.url ?? null, size: l.size ?? 0, path: r.path }; });
  } catch (err) {
    logger.warn('drainTurnLinkArtifacts failed (returning empty)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return [];
  }
}

/** What a send tool already carried this turn, files or a link's address in its words: mark those artifact rows
 *  delivered, so no later drain or reply hands it out again. */
export function settleSent(agentId: string, turnNumber: number, sentPaths: string[], words: string): void {
  if (sentPaths.length === 0 && !words) return;
  try {
    const sizeOf = (f: string): number => { try { return statSync(f).size; } catch { return -1; } };
    const sent = new Set(sentPaths);
    const db = getDb();
    const rows = db.prepare(
      `SELECT id, kind, path, payload_json FROM turn_artifacts
        WHERE agent_id = ? AND turn_number = ? AND delivered_at IS NULL AND kind IN ('attachment', 'link')`,
    ).all(agentId, turnNumber) as Array<{ id: string; kind: string; path: string | null; payload_json: string | null }>;
    // A file's other rows that hold an address go with the sent one; its row as written stays, for the owner's line.
    const linked = new Set(rows.filter((r) => {
      const url = r.kind === 'link' ? linkOf(r.payload_json).url : undefined;
      return !!url && words.includes(url);
    }).map((r) => r.path));
    // A link row's path is the sent file itself; an attachment row's path is an uploads copy, so its payload's
    // filename and the file's live size are what name it.
    const matched: string[] = [];
    for (const r of rows) {
      let hit = !!r.path && (sent.has(r.path) || (r.kind === 'link' && linked.has(r.path) && !!linkOf(r.payload_json).url));
      if (!hit && r.kind === 'attachment') {
        try {
          const p = JSON.parse(r.payload_json ?? '{}') as { filename?: string; size?: number };
          hit = !!p.filename && typeof p.size === 'number'
            && sentPaths.some((f) => path.basename(f) === p.filename && sizeOf(f) === p.size);
        } catch { /* a corrupt row matches nothing */ }
      }
      if (hit) matched.push(r.id);
    }
    if (matched.length === 0) return;
    const mark = db.prepare(
      "UPDATE turn_artifacts SET delivered_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND delivered_at IS NULL",
    );
    db.transaction(() => { for (const id of matched) mark.run(id); })();
  } catch (err) {
    logger.warn('settleSent failed (the file or link may surface again on a later drain)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}
