import { WORKING_NOTE_PREFIX, stripMoodMarker, stripNoReplySentinel } from '@dojo/shared';
import { redactHandedCredentials } from '../../credentials/secret-fields.js';
import { getDb } from '../../db/connection.js';
import { START_ACK_ORIGIN_INTENT } from '../../memory/origin-intents.js';
import { realAnswerInConversationSince } from '../../work/ask-settlement.js';
import { askIdForMessage, joinState } from '../../work/store.js';
import { sqlTime } from '../../work/tracker-view.js';
import type { TurnContext } from '../turn-context.js';

/** Was the person shown a plain working note or the delivered start line this turn? Internal notes don't
 *  count; startAckRepliedNow asks about delivery. An unreadable store answers no, so the line is asked. */
export function personShownALineThisTurn(agentId: string, turnNumber: number): boolean {
  try {
    return !!getDb().prepare(`
      SELECT 1 FROM messages
       WHERE agent_id = ? AND turn_number = ? AND lane = 'owner' AND retired_at IS NULL
         AND ((role = 'system' AND substr(content, 1, ?) = ?)
           OR (role = 'assistant' AND origin_intent = ?))
       LIMIT 1`).get(agentId, turnNumber, WORKING_NOTE_PREFIX.length, WORKING_NOTE_PREFIX, START_ACK_ORIGIN_INTENT);
  } catch {
    return false;
  }
}

/** The start line this turn's person has on the request it serves, said now or in an earlier turn that was cut, word for
 *  word; null when none was said or its send is not done. */
export function startLineHeard(agentId: string, turnNumber: number): string | null {
  const row = getDb().prepare(`SELECT content FROM messages m WHERE agent_id = ? AND origin_intent = ?
    AND turn_number IN (SELECT t.turn_number FROM turns n JOIN turns t ON t.agent_id = n.agent_id AND t.root_id = n.root_id WHERE n.agent_id = m.agent_id AND n.turn_number = ?)
    AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.agent_id = m.agent_id AND d.turn_number = m.turn_number AND d.tool = 'engine-ack' AND d.outcome <> 'delivered')
    ORDER BY turn_number DESC, seq DESC LIMIT 1`)
    .get(agentId, START_ACK_ORIGIN_INTENT, turnNumber) as { content: string } | undefined;
  return row ? stripMoodMarker(row.content).trim() : null;
}

/** The newest real answer the person was given in this conversation after they wrote the request the turn serves, word for
 *  word: one to another request, for this one's own turns did not answer it. Null when none, or when a helper's answer to it is owed. */
export function answerHeardSince(agentId: string, root: TurnContext['root']): string | null {
  if (root?.kind !== 'ask' || (joinState(askIdForMessage(root.id))?.landed ?? 0) > 0) return null;
  const asked = getDb().prepare('SELECT seq, created_at AS at FROM messages WHERE id = ?').get(root.id) as { seq: number; at: number } | undefined;
  if (!asked) return null;
  const since = sqlTime(asked.at);
  const answer = realAnswerInConversationSince(agentId, root.conversationId ?? null, since,
    (d) => d.request !== root.id && !!d.words?.trim() && (d.seq === null ? d.at > since : d.seq > asked.seq));
  return answer && stripMoodMarker(answer.words!).trim();
}

/** What a caller heard of this turn's words beside the start line `line`; empty off a call. */
export async function heardBeside(agentId: string, turnCtx: TurnContext, line: string | null): Promise<string> {
  const heard = stripNoReplySentinel(stripMoodMarker((await Promise.all(turnCtx.phoneStreamSaid)).filter(Boolean).join(' ')));
  return redactHandedCredentials(agentId, heard).replaceAll(line ?? '', '').trim();
}
