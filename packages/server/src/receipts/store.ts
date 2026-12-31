// Engine-written receipts: the SOLE writer of tool_receipts rows. A side-effecting tool calls
// writeToolReceipt AFTER its provider call returns, so a model cannot fabricate a "sent it."
// HARD RULES: engine-written only; `detail` holds status/anomaly JSON, never bodies or secrets.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { createLogger } from '../logger.js';
import { getCurrentToolCallId } from '../agent/turn-state.js';
import { turnStamp } from '../agent/turn-context.js';
import { keptWords, noteReceiptForOutbound } from '../agent/v2/outbound.js';

// Bounds the sent_text copy (the pending-question header displays 300 chars).
export const SENT_TEXT_MAX_CHARS = 500;

/** The `sent_text` of a send: the start of the words its delivery row keeps, credentials blanked before the cut. */
export const receiptWords = (agentId: string, text: string, receiptId?: string): string | null =>
  startOf(keptWords('delivered', agentId, text, receiptId)?.text ?? '') || null;
/** The part of a send's words that its receipt holds. */
export const startOf = (words: string): string => words.trim().slice(0, SENT_TEXT_MAX_CHARS).trim();

const logger = createLogger('receipts');

export type ReceiptTier = 1 | 2 | 3;
export type ReceiptBasis = 'provider-id' | 'refetch' | 'http-status' | 'exit-code';

export interface WriteReceiptParams {
  agentId: string;
  tool: string;                 // canonical tool name
  tier: ReceiptTier;
  verified: boolean;
  basis: ReceiptBasis;
  providerId?: string | null;   // Gmail message id, Twilio SID, Graph/event id, ...
  threadId?: string | null;
  recipient?: string | null;
  taskId?: string | null;
  // WHAT was sent, whole; the row keeps `receiptWords` of it.
  sentText?: string | null;
  // Status / anomaly data only, never bodies or secrets.
  detail?: Record<string, unknown> | null;
  sim?: boolean;
  // Skip the paired audit_log row when the caller writes its own.
  skipAudit?: boolean;
}

export interface ToolReceiptRow {
  id: string;
  agent_id: string;
  tool: string;
  tier: number;
  verified: number;
  basis: string;
  provider_id: string | null;
  thread_id: string | null;
  recipient: string | null;
  detail: string | null;
  audit_id: string | null;
  task_id: string | null;
  sim: number;
  // Null for receipts written outside a turn.
  conv_key: string | null;
  turn_number: number | null;
  sent_text: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Persist a receipt, write the paired audit_log row, and register the id in the current turn.
 * On DB failure it logs and returns the id unregistered, so the gate never counts it.
 */
export function writeToolReceipt(params: WriteReceiptParams): string {
  const {
    agentId, tool, tier, verified, basis,
    providerId = null, threadId = null, recipient = null, taskId = null,
    sentText = null, detail = null, sim = false, skipAudit = false,
  } = params;

  const receiptId = uuidv4();
  const auditId = skipAudit ? null : uuidv4();
  const detailJson = detail ? JSON.stringify(detail) : null;
  // Attributed to the declared or live turn; NULL outside one.
  const { convKey, turnNumber, root } = turnStamp(agentId);

  try {
    const db = getDb();
    // The audit row and receipt row are ONE unit: tool_receipts.audit_id points at the audit row.
    withUnit(() => {
    if (auditId) {
      db.prepare(`
        INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, created_at)
        VALUES (?, ?, 'tool_call', ?, 'success', ?, datetime('now'))
      `).run(auditId, agentId, tool, `receipt=${receiptId}`);
    }

    const liveCallId = getCurrentToolCallId(agentId);
    db.prepare(`
      INSERT INTO tool_receipts (
        id, agent_id, tool, tier, verified, basis,
        provider_id, thread_id, recipient, task_id, detail, audit_id, sim,
        conv_key, turn_number, sent_text, call_id, root_kind, root_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      receiptId, agentId, tool, tier, verified ? 1 : 0, basis,
      providerId, threadId, recipient, taskId, detailJson, auditId, sim ? 1 : 0,
      convKey, turnNumber, receiptWords(agentId, sentText ?? '', receiptId), liveCallId, root?.kind ?? null, root?.id ?? null,
    );
    });

    // Link the delivery this receipt proves; a no-op outside an outbound scope.
    noteReceiptForOutbound(receiptId);

    logger.info('tool receipt written', {
      tool, tier, verified, basis,
      providerId: providerId ?? null,
      sim: sim ? 1 : 0,
      receiptId,
    }, agentId);
  } catch (err) {
    logger.error('Failed to write tool receipt', {
      tool, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }

  return receiptId;
}

/** Corrects what a receipt says when what it confirmed did not last. */
export function amendReceipt(id: string, detail: Record<string, unknown>): void {
  try {
    getDb().prepare("UPDATE tool_receipts SET detail = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(detail), id);
  } catch (err) { logger.error('Failed to correct tool receipt', { id, error: err instanceof Error ? err.message : String(err) }); }
}

/** SQL: a send already recorded as delivered holds this receipt, so it proves no other send. */
const HELD_BY_A_SEND = "EXISTS (SELECT 1 FROM deliveries d WHERE d.agent_id = tool_receipts.agent_id AND d.receipt_id = tool_receipts.id AND d.outcome = 'delivered')";

/** The provider's message with this id is a send already recorded as delivered. */
export const isARecordedSend = (agentId: string, providerId: string): boolean => getDb().prepare(
  `SELECT 1 FROM tool_receipts WHERE agent_id = ? AND provider_id = ? AND ${HELD_BY_A_SEND}`).get(agentId, providerId) !== undefined;

/** The receipt of a send on record as gone, or null. Null means unknown, never "not sent": a failed write leaves no row.
 *  `verified` on the call id form asks the engine's verified record only: an agent-to-agent send counts as work only then. */
export function receiptOfSend(agentId: string, by: { callId: string; verified?: boolean }
  | { tool: string; recipient: string; sentText: string; rootKind: string; rootId: string; since: string }): string | null {
  const row = 'callId' in by
    ? getDb().prepare(`SELECT id FROM tool_receipts WHERE agent_id = ? AND call_id = ?${by.verified ? ' AND verified = 1' : ''} LIMIT 1`)
      .get(agentId, by.callId)
    : getDb().prepare(`SELECT id FROM tool_receipts WHERE agent_id = ? AND tool = ? AND recipient = ? AND sent_text = ?
        AND root_kind = ? AND root_id = ? AND created_at >= ? AND NOT ${HELD_BY_A_SEND} LIMIT 1`)
      .get(agentId, by.tool, by.recipient, receiptWords(agentId, by.sentText), by.rootKind, by.rootId, by.since);
  return (row as { id: string } | undefined)?.id ?? null;
}

/** SQL: leaves out the receipt of a control set on a page or screen (`agent/surface/receipt.ts`), which sent nothing to anyone. */
export const NOT_AN_ACT = "json_extract(detail, '$.set') IS NULL";

/** What went out for this task, newest first. */
export function getReceiptsForTask(taskId: string): ToolReceiptRow[] {
  const db = getDb();
  return db.prepare(
    `SELECT * FROM tool_receipts WHERE task_id = ? AND ${NOT_AN_ACT} ORDER BY created_at DESC`
  ).all(taskId) as ToolReceiptRow[];
}
