// End-of-history marker by DELIVERY STATE: the twin is for a served message that arrived while an earlier turn ran.
import { getDb } from '../db/connection.js';
import { turnContext as liveTurnContext } from '../agent/turn-context.js';
import { servedOwnerMessageIds } from './served-ask.js';

/** Both texts fit the marker lane's 216-char reserve (`lanes.ts`); the SERVED_ABOVE twin keeps its head. */
export const END_OF_HISTORY =
  '[Engine: end of recorded history. Everything above, including your own final ' +
  'replies, was already delivered to its recipients. Continue from the newest ' +
  'event of THIS turn; do not re-send or re-answer anything above.]';

const END_OF_HISTORY_SERVED_ABOVE =
  '[Engine: end of recorded history. The message this turn is answering arrived while an earlier turn ran ' +
  'and is NOT yet answered. All else above was delivered: answer it now in the light of what they already have.]';

export function endOfHistoryMarker(agentId: string): string {
  const served = servedOwnerMessageIds(agentId);
  if (served.length === 0) return END_OF_HISTORY;
  // Arrived mid-turn (an earlier turn had picked up before it and wrote after it), and no earlier turn served it yet.
  const late = getDb().prepare(
    `SELECT 1 FROM messages m JOIN messages a ON a.agent_id = m.agent_id AND a.seq > m.seq AND a.role = 'assistant'
       JOIN turns t ON t.agent_id = a.agent_id AND t.turn_number = a.turn_number AND t.pickup_seq < m.seq
      WHERE m.agent_id = @agentId AND m.id IN (SELECT value FROM json_each(@served)) AND a.turn_number <> @now
        AND NOT EXISTS (SELECT 1 FROM turns r WHERE r.agent_id = m.agent_id AND r.root_id = m.id AND r.turn_number <> @now) LIMIT 1`,
  ).get({ agentId, served: JSON.stringify(served), now: liveTurnContext(agentId)?.turnNumber ?? -1 });
  return late ? END_OF_HISTORY_SERVED_ABOVE : END_OF_HISTORY;
}
