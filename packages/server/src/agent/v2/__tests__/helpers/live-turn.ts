// A running turn as the product records it at its start: the in-memory bag, its `turns` row, the claim mark on
// the request it serves and the job mark on the job it carries (preflight/counterparty-and-record.ts).
import { getDb } from '../../../../db/connection.js';
import { openTurnContext, type TurnContext } from '../../../turn-context.js';
import { appendWorkEvent, askIdForMessage, stampClaimingTurn } from '../../../../work/store.js';

const sqlTime = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

export function liveTurn(agentId: string, fields: Partial<TurnContext> & { turnNumber: number }): TurnContext {
  const ctx = Object.assign(openTurnContext(agentId), fields);
  const n = fields.turnNumber;
  const root = ctx.root ?? null;
  getDb().prepare(`INSERT OR IGNORE INTO turns (agent_id, turn_number, root_kind, root_id, source_message_id, answered, started_at, pickup_seq)
    VALUES (?, ?, ?, ?, ?, 0, ?, (SELECT COALESCE(MAX(seq), 0) FROM messages))`).run(agentId, n, root?.kind ?? null, root?.id ?? null, root?.sourceMessageId ?? null, sqlTime(Date.now()));
  if (root?.kind === 'ask') stampClaimingTurn(askIdForMessage(root.id), n);
  if (ctx.servedJob) appendWorkEvent(ctx.servedJob, 'claim_turn', 'engine', { turn_number: n, agent_id: agentId, how: 'job' });
  return ctx;
}

/** A turn as its `turns` row records it, ended unless `open`, on the JS clock the rows written in it read; returns its number. */
export function turnRow(agentId: string, n: number, root: { kind: string; id: string } | null, open = false): number {
  getDb().prepare(`INSERT OR IGNORE INTO turns (agent_id, turn_number, root_kind, root_id, started_at, ended_at, exit_reason, answered, pickup_seq)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, (SELECT COALESCE(MAX(seq), 0) FROM messages))`).run(agentId, n, root?.kind ?? null, root?.id ?? null, sqlTime(Date.now() - 1000),
    open ? null : sqlTime(Date.now() + 1000), open ? null : 'answered');
  return n;
}

/** The turn picked up every message written so far: its record's pick-up mark, made or moved up. */
export function pickedUp(agentId: string, n: number): void {
  getDb().prepare(`INSERT INTO turns (agent_id, turn_number, started_at, answered, pickup_seq)
    VALUES (?, ?, datetime('now'), 0, (SELECT COALESCE(MAX(seq), 0) FROM messages))
    ON CONFLICT (agent_id, turn_number) DO UPDATE SET pickup_seq = excluded.pickup_seq`).run(agentId, n);
}
