// What an end ends, behind every door that calls work off: a request, its only card, a piece and its job, or one task,
// resolved by what the row is; everything under it ends in `transition`'s cascade, in this one unit.
import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { broadcast } from '../gateway/ws.js';
import { resolveCompletedJoin } from '../agent/a2a-transport.js';
import { abandonedBySql, askIdForMessage, isTerminal, jobOfPieceSql, OWNER_TASK, settlePieceWithoutResult, transition, type Actor, type PieceSettleResult } from './store.js';
import { decide, endCardsOf, refused, type DecideResult } from './done/decide.js';
import { cardOfSql, requestParts, takenUpByLiveTurn } from './ask-settlement.js';
import { clearReferencesToWork } from './work-refs.js';
import { onHelperEnded } from './task-ended.js';

/** The owner (no decider; `via` relays his words), or an agent, whose `ownerQuote` makes it his once `decide` verifies it. */
export interface CallOffBy { deciderAgentId: string | null; ownerQuote?: string; via?: string }
export const OWNER: CallOffBy = { deciderAgentId: null };

const ended = (id: string, reason: string): DecideResult => ({ kind: 'decided', to: 'abandoned', unclosed: [], text: `Ended: [${id}]. Reason: ${reason}` });

/** The request ends, and every card linked to it (any holder, handed in included) is cancelled with it. */
function endRequest(askId: string, by: CallOffBy, reason: string): DecideResult {
  const r = transition(askId, { to: 'abandoned', by: by.deciderAgentId === null ? 'owner' : 'agent', actorId: by.deciderAgentId ?? by.via ?? 'owner', reason });
  if (r.kind !== 'applied') return refused(`[${askId}] was not ended (${r.detail}).`);
  endCardsOf(askId, 'abandoned', by.deciderAgentId, reason);
  return ended(askId, reason);
}

/** THE ONE END OF A PIECE (a call-off, or the engine giving it up: `by` scheduler). A request whose last piece this was
 *  ends as his in this unit when every part of it was his; `judged` false leaves its join to the caller. */
export function endPiece(pieceId: string, reason: string, by: Exclude<Actor, 'engine'>, actorId: string): PieceSettleResult & { judged: boolean } {
  const s = settlePieceWithoutResult(pieceId, { to: 'abandoned', reason, actorId, by });
  const open = s.result.kind === 'applied' && s.join.complete && !isTerminal(s.join.parentState);
  // His end of its last working part, with nothing come back, ends the request quietly as his.
  const quiet = open && by === 'owner' && s.join.outcome === 'fail-closed' && requestParts(s.join.id) !== 'working';
  if (quiet) endRequest(s.join.id, { deciderAgentId: null, via: actorId }, reason);
  return { ...s, judged: !open || quiet };
}

export function callOff(workId: string, by: CallOffBy, reason: string): DecideResult {
  return withUnit((): DecideResult => {
    const w = getDb().prepare(`SELECT w.kind, w.root_kind AS rootKind,
        (SELECT a.id FROM work a WHERE a.kind = 'ask' AND a.agent_id = w.requester_id AND a.root_id = w.source_message_id
           AND a.state NOT IN ('done', 'failed', 'abandoned')) AS request,
        (SELECT COUNT(*) FROM work a JOIN work c ON ${cardOfSql('c', 'a')}
          WHERE a.kind = 'ask' AND a.agent_id = w.requester_id AND a.root_id = w.source_message_id) AS cards,
        (SELECT p.id FROM work p WHERE p.root_kind = 'a2a_thread' AND ${jobOfPieceSql('w', 'p')}
           AND p.state IN ('open', 'claimed', 'blocked') ORDER BY p.opened_at DESC LIMIT 1) AS piece
      FROM work w WHERE w.id = ?`).get(workId) as { kind: string; rootKind: string; request: string | null; cards: number; piece: string | null } | undefined;
    if (!w) return refused(`there is no work ${workId}.`);
    if (w.kind === 'ask') return endRequest(workId, by, reason);
    const owner = by.deciderAgentId === null || !!by.ownerQuote?.trim();
    const isPiece = w.rootKind === 'a2a_thread';
    const d = isPiece ? ended(workId, reason) : decide({ workId, deciderAgentId: by.deciderAgentId, ownerQuote: by.ownerQuote, verdict: 'cancel', reason });
    const piece = isPiece ? workId : d.kind === 'decided' && owner ? w.piece : null;
    const s = piece ? endPiece(piece, reason, owner ? 'owner' : 'agent', by.deciderAgentId ?? by.via ?? 'owner') : null;
    if (s && !s.judged) resolveCompletedJoin(s.join);
    if (isPiece && s?.result.kind !== 'applied') return refused(`[${workId}] was not ended (${s?.result.kind}).`);
    if (d.kind !== 'decided' || !owner || !w.request) return d;
    if (w.cards === 1 || requestParts(w.request) !== 'working') {
      endRequest(w.request, { deciderAgentId: null, via: by.deciderAgentId ?? undefined }, reason);
      return d;
    }
    return { ...d, text: `${d.text} Its request [${w.request}] goes on with its other parts; to end all of it on the owner's words, work_close_request(id="${w.request}", disposition="dropped", note=<the owner's exact words>).` };
  });
}

/** The owner ends his own waiting message while the agent is still busy: only the ask's state moves, exactly as
 *  Stop's call-off does, and the message is never deleted ("taken back" is a mark). Once the agent has started on
 *  it (`claimed` and past, or taken up by the running turn) the press says so and nothing changes. */
export function takeBack(agentId: string, messageId: string): 'taken-back' | 'started' | 'not-found' {
  return withUnit((): 'taken-back' | 'started' | 'not-found' => {
    const m = getDb().prepare('SELECT role, lane FROM messages WHERE id = ? AND agent_id = ?')
      .get(messageId, agentId) as { role: string; lane: string } | undefined;
    if (!m || m.role !== 'user' || m.lane !== 'owner') return 'not-found';
    const askId = askIdForMessage(messageId);
    const w = getDb().prepare(`SELECT state, ${abandonedBySql('work', 'owner')} AS his FROM work WHERE id = ?`).get(askId) as { state: string; his: number } | undefined;
    if (w?.state === 'abandoned' && w.his) return 'taken-back';
    if (!w || w.state !== 'open' || takenUpByLiveTurn({ id: askId, agent_id: agentId })) return 'started';
    return callOff(askId, OWNER, 'taken back by the owner before the agent started on it').kind === 'decided'
      ? 'taken-back' : 'started';
  });
}

/** A helper ended (`terminateAgent`) has its open pieces called off: as the owner's when he removed it, else each
 *  asker's plain end. */
onHelperEnded((helperId, byOwner) => {
  const pieces = getDb().prepare(`SELECT id, agent_id AS asker FROM work WHERE root_kind = 'a2a_thread' AND assignee_agent = ?
    AND state IN ('open', 'claimed', 'blocked')`).all(helperId) as Array<{ id: string; asker: string }>;
  for (const p of pieces) callOff(p.id, byOwner ? OWNER : { deciderAgentId: p.asker }, 'its helper was ended');
});

/** The owner deletes a tracker row and its children, calling their helpers' work off as his. References are cleared
 *  children first: clearing the row's own first would null the `parent_id` the children's delete matches on. */
export function deleteTrackerRow(id: string): number {
  const db = getDb();
  let changes = 0;
  withUnit(() => {
    const open = db.prepare(`SELECT id FROM work WHERE kind = 'task' AND root_kind NOT IN ('a2a_thread', '${OWNER_TASK}') AND (id = ? OR parent_id = ?)
      AND state NOT IN ('done', 'failed', 'abandoned')`).all(id, id) as Array<{ id: string }>;
    for (const t of open) callOff(t.id, OWNER, 'the owner deleted it on the dashboard');
    const children = (db.prepare("SELECT id FROM work WHERE parent_id = ? AND root_kind <> 'a2a_thread'").all(id) as
      Array<{ id: string }>).map(r => r.id);
    clearReferencesToWork(children);         // every reference, for the children
    db.prepare("DELETE FROM work WHERE parent_id = ? AND root_kind <> 'a2a_thread'").run(id);
    clearReferencesToWork([id]);             // every reference, for the row itself
    changes = db.prepare('DELETE FROM work WHERE id = ?').run(id).changes;
  });
  if (changes > 0) broadcast({ type: 'tracker:row_deleted', data: { id } });
  return changes;
}
