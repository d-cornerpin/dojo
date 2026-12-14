// THE RECORD of what the agent brought the owner unasked. `checkRaise` writes the tell and questions the door it
// was aimed at; it refuses nothing and holds nothing, and the engine itself never writes a word to the owner.
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { getOwnerName } from '../../config/platform.js';
import { checkRequired } from '../../agent/tool-helpers.js';
import { turnContext } from '../../agent/turn-context.js';
import { queueEmbedding } from '../../memory/embeddings.js';
import { recordVaultUse } from '../../vault/store.js';
import { initiativeOn, ownerDoors } from '../owner-now.js';

/** A ref that already names its kind stands; a bare id becomes the row it names on one read; anything else stays as written. */
function refOf(word: string): string {
  if (/^(msg|vault|work|cal):/.test(word)) return word;
  const db = getDb(), has = (table: string) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(word);
  return has('messages') ? `msg:${word}` : has('vault_entries') ? `vault:${word}` : has('work') ? `work:${word}` : word;
}

export async function checkRaise(agentId: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
  if (args.decision !== 'tell') return { content: 'Error: decision must be "tell".', isError: true };
  const bad = checkRequired([
    { name: 'topic', value: args.topic, type: 'string' },
    { name: 'decision', value: args.decision, type: 'string' },
    { name: 'why', value: args.why, type: 'string' },
  ]);
  if (bad) return { content: bad, isError: true };
  const refs = (Array.isArray(args.about) ? args.about : []).filter((a): a is string => typeof a === 'string').slice(0, 20).map(refOf);

  const doors = ownerDoors();
  const door = doors.find((d) => d.door === args.channel);
  if (!door) {
    if (!initiativeOn()) return { content: `Recorded nothing: the owner's switch for acting on your own is off, so tell ${getOwnerName()} on the dashboard: raise with channel dashboard and your words in message.`, isError: false };
    const wanted = typeof args.channel === 'string' && args.channel ? args.channel : '(no channel)';
    return { content: `Recorded nothing: ${wanted} is not set up on this box; these are: ${doors.map((d) => d.door).join(', ')}.`, isError: false };
  }

  const id = uuidv4();
  // created_at is UTC text at one-second resolution, so every later read of a raise's time is unixepoch(created_at) * 1000: a bare column compared with a millisecond number passes every row.
  getDb().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number) VALUES (?, ?, ?, ?, 'told', ?, ?, ?)`)
    .run(id, agentId, args.topic as string, JSON.stringify(refs), door.door, args.why as string, turnContext(agentId)?.turnNumber ?? null);
  queueEmbedding('raise', id, agentId, args.topic as string);
  for (const ref of refs) if (ref.startsWith('vault:')) recordVaultUse([ref.slice('vault:'.length)]);
  if (door.door === 'dashboard') return { content: `Recorded. Write it to ${getOwnerName()} as your reply on this turn.`, isError: false };
  return { content: `Recorded; nothing has been sent yet. Send it now with ${door.how}.`, isError: false };
}
