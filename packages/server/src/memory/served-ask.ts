// The messages a running turn's reply is addressed to: its trigger and the open requests after it in its talk (`answeredWithSql`),
// up to the turn's pick-up mark (a later arrival waits for its own turn). The assembler re-emits any a fold took out of
// view (`memory/assembler.ts` `tailRender`). No running turn: `[]`.

import { getDb } from '../db/connection.js';
import { turnContext } from '../agent/turn-context.js';
import { currentAddress } from '../agent/v2/turn-address.js';
import { OWED_ASK_SHOWN_MARKER } from '../work/delegated-relay-evidence.js';
import { originOfTasks } from '../work/job-origin.js';
import { answeredWithSql } from './conversations.js';
import { getMessagesByIds } from './store.js';
import { repliedOnThread } from './message-store.js';
import type { Message } from '@dojo/shared';
import type { Database } from 'better-sqlite3';

export function servedOwnerMessageIds(agentId: string): string[] {
  try {
    const bag = turnContext(agentId);
    if (!bag) return [];
    const db = getDb();
    if (bag.root?.kind === 'ask' && bag.root.sourceMessageId) {
      const trigger = bag.root.sourceMessageId;
      const rows = db.prepare(
        `SELECT m.id AS id FROM messages m
          WHERE m.id = @trigger AND m.agent_id = @agentId AND m.role = 'user'
             OR (m.agent_id = @agentId AND m.role = 'user'
                 AND m.conversation_id IN ${answeredWithSql('(SELECT conversation_id FROM messages WHERE id = @trigger)')}
                 AND m.seq > (SELECT seq FROM messages WHERE id = @trigger)
                 AND (@pickup IS NULL OR m.seq <= @pickup)
                 AND EXISTS (SELECT 1 FROM work w WHERE w.kind = 'ask' AND w.root_id = m.id AND w.state = 'open'))
          ORDER BY m.seq ASC`,
      ).all({ agentId, trigger, pickup: bag.pickupSeq }) as Array<{ id: string }>;
      return rows.map((r) => r.id);
    }
    // A trigger-less run (A2A, scheduler, engine event) serves nothing it did not pick up; a job turn started by a
    // person's request is rooted in it above.
    return [];
  } catch {
    return [];
  }
}

/** The spoken message `id` while no model has begun to read it and the owner has sent nothing after it: its words so
 *  far, and the conversation it stands in. */
export function unreadSpokenMessage(agentId: string, id: string): { content: string; conversationId: string; inboundMeta: string | null } | undefined {
  const bag = turnContext(agentId);
  // The mark of a turn still gathering is not final: that turn reads the message whole.
  const gathering = bag && !bag.readingBegan ? bag.turnNumber ?? null : null;
  return getDb().prepare(
    `SELECT m.content, m.conversation_id AS conversationId, m.inbound_meta AS inboundMeta
       FROM messages m JOIN work w ON w.kind = 'ask' AND w.root_id = m.id AND w.state IN ('open', 'claimed')
      WHERE m.id = @id AND m.agent_id = @agentId AND m.channel = 'voice'
        AND NOT EXISTS (SELECT 1 FROM messages n WHERE n.agent_id = @agentId AND n.seq > m.seq AND n.role = 'user' AND n.lane = 'owner' AND n.sender_id = 'owner')
        AND m.seq > COALESCE((SELECT t.pickup_seq FROM turns t WHERE t.agent_id = @agentId AND t.turn_number IS NOT @gathering ORDER BY t.turn_number DESC LIMIT 1), 0)
        AND NOT EXISTS (SELECT 1 FROM work_events e WHERE e.work_id = w.id AND json_extract(e.payload, '$.marker') = '${OWED_ASK_SHOWN_MARKER}')`,
  ).get({ agentId, id, gathering }) as ReturnType<typeof unreadSpokenMessage>;
}

const spokenByTurn = new WeakMap<object, boolean>();

/** The running turn answers a request spoken in voice mode, so its reply is read aloud. Decided from the owner
 *  messages it serves (an ask, its continuation, or an engine wake rooted in the ask), once these are final. */
export function turnAnswersSpokenRequest(agentId: string): boolean {
  const bag = turnContext(agentId);
  if (!bag) return false;
  let spoken = spokenByTurn.get(bag);
  if (spoken === undefined) {
    try {
      spoken = getDb().prepare("SELECT 1 FROM messages WHERE id IN (SELECT value FROM json_each(?)) AND channel = 'voice'").get(JSON.stringify(servedOwnerMessageIds(agentId))) !== undefined;
    } catch { spoken = false; }
    if (bag.readingBegan) spokenByTurn.set(bag, spoken);
  }
  return spoken;
}

/** The reply-needed message a running A2A turn answers, until answered, else `[]`: the request the preflight
 *  picked for it; kept apart from the owner's words, which a park carries. */
export function servedAssignMessageIds(agentId: string): string[] {
  try {
    const bag = turnContext(agentId);
    if (bag?.kind !== 'a2a') return [];
    // A job turn serves the request its job started from, replied to or not: its root is that thread, found from
    // the job's task (`work/job-origin.ts`).
    if (bag.root?.kind === 'a2a' && bag.servedJob) {
      const origin = originOfTasks(agentId, [bag.servedJob]);
      if (origin?.kind === 'a2a' && origin.threadId === bag.root.id && origin.messageId) return [origin.messageId];
    }
    const r = bag.servedRequest;
    return r && !repliedOnThread(agentId, r.fromId, r.threadId, 0, undefined, r.pickupMark) ? [r.messageId] : [];
  } catch {
    return [];
  }
}

/** The id of this agent's message at `seq` (the "rowid" the inbound reads carry), or null. */
export function messageIdAtSeq(db: Database, agentId: string, seq: number): string | null {
  try {
    return (db.prepare('SELECT id FROM messages WHERE agent_id = ? AND seq = ?').get(agentId, seq) as { id: string } | undefined)?.id ?? null;
  } catch {
    return null;
  }
}

/** The row that woke the running turn, for a turn kind whose root is not itself a message; `[]` otherwise.
 *  An ask's trigger is already `servedOwnerMessageIds`' first answer. */
export function servedTriggerMessageIds(agentId: string): string[] {
  try {
    const bag = turnContext(agentId);
    return bag && bag.root?.kind !== 'ask' && bag.triggerMessageId ? [bag.triggerMessageId] : [];
  } catch {
    return [];
  }
}

/** Every message the running turn serves; the first is the one that started it. */
export const servedIds = (agentId: string): string[] =>
  [...new Set([...servedOwnerMessageIds(agentId), ...servedAssignMessageIds(agentId), ...servedTriggerMessageIds(agentId)])];

/** The message the running turn answers, or null. A notice turn has no root to serve, so its turn record
 *  names the notice it was started by. */
export const answeredMessageId = (agentId: string): string | null => {
  const served = servedIds(agentId)[0];
  if (served) return served;
  if (currentAddress(agentId)?.kind !== 'notification') return null;
  try {
    const turnNumber = turnContext(agentId)?.turnNumber;
    if (turnNumber == null) return null;
    return (getDb().prepare('SELECT source_message_id FROM turns WHERE agent_id = ? AND turn_number = ?')
      .get(agentId, turnNumber) as { source_message_id: string | null } | undefined)?.source_message_id ?? null;
  } catch {
    return null;
  }
};

/** The served rows that are NOT among `inView` (compared by id), as stored rows, oldest first. */
export function servedRowsOutOfView(agentId: string, inView: readonly { id: string }[]): Message[] {
  const ids = servedIds(agentId);
  if (ids.length === 0) return [];
  const seen = new Set(inView.map((m) => m.id));
  const missing = ids.filter((id) => !seen.has(id));
  if (missing.length === 0) return [];
  try {
    return getMessagesByIds(missing).sort((a, b) => (a.rowid ?? 0) - (b.rowid ?? 0));
  } catch {
    return [];
  }
}
