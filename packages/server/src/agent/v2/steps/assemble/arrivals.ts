// The messages a person's turn answers, and those that came between its pick-up and its first model call.

import { getDb } from '../../../../db/connection.js';
import { broadcast } from '../../../../gateway/ws.js';
import { servedOwnerMessageIds } from '../../../../memory/served-ask.js';
import type { personWords } from '../../../../tracker/owner-words.js';
import { dropQueuedWake, isStopFenced } from '../../../shared-state.js';
import type { TurnContext } from '../../../turn-context.js';
import { liftStandDowns } from '../../../../work/ask-settlement.js';
import { appendWorkEvent, askIdForMessage } from '../../../../work/store.js';
import { requestsTakenUpBy } from '../../../../work/task-turns.js';
import { getOwedMidTurnArrivals, personArrivedSince } from '../../counterparty.js';
import { takePickUpMark } from '../../turn-record.js';

export type AskRow = Parameters<typeof personWords>[0];

/** The stored rows the turn answers, oldest first; `trigger` stands alone when none can be read. */
export function servedAskRows(agentId: string, trigger: string): AskRow[] {
  const rows = getDb().prepare('SELECT content, channel, inbound_meta FROM messages WHERE id IN (SELECT value FROM json_each(?)) ORDER BY seq')
    .all(JSON.stringify(servedOwnerMessageIds(agentId))) as AskRow[];
  return rows.length > 0 ? rows : [{ content: trigger, channel: null, inbound_meta: null }];
}

/** Records each message the turn answers as taken up by it, where `requestsTakenUpBy` reads it, and tells the page. */
export function recordTakenUp(agentId: string, turnNumber: number): void {
  const messageIds = servedOwnerMessageIds(agentId);
  const known = requestsTakenUpBy(agentId, turnNumber);
  for (const id of messageIds.map(askIdForMessage)) if (!known.includes(id)) appendWorkEvent(id, 'audit', 'engine', { marker: 'taken_up', turn: turnNumber });
  if (messageIds.length > 0) broadcast({ type: 'chat:taken_up', agentId, messageIds });
}

/** Takes up what the person wrote in this conversation since the mark; false after a Stop, when nothing came, or when some
 *  of it came by another door (typed beside spoken), which this turn's answer cannot close. The wake queued since
 *  `pickedUpAt` is dropped when nothing else arrived and nobody else waits, or it would start a turn with nothing to do. */
export function takeUpArrivals(agentId: string, turnCtx: TurnContext, pickedUpAt: number): boolean {
  const key = turnCtx.convKey;
  if (!key || isStopFenced(agentId)) return false;
  const late = getOwedMidTurnArrivals(agentId, key, turnCtx.pickupSeq ?? 0);
  if (late.length === 0 || late.some((m) => m.conversationId !== turnCtx.conversationId)) return false;
  takePickUpMark(agentId, turnCtx);
  recordTakenUp(agentId, turnCtx.turnNumber!);
  liftStandDowns(agentId, turnCtx.conversationId);
  const { n } = getDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'user' AND seq > ?").get(agentId, pickedUpAt) as { n: number };
  if (n === getOwedMidTurnArrivals(agentId, key, pickedUpAt).length && !personArrivedSince(agentId, turnCtx.pickupSeq ?? 0, key)) dropQueuedWake(agentId);
  return true;
}
