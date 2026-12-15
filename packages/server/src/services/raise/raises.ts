// THE RECORD of what the agent brought the owner unasked. `checkRaise` writes the tell and questions the door it
// was aimed at; it refuses nothing and holds nothing, and the engine itself never writes a word to the owner.
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { getOwnerName } from '../../config/platform.js';
import { setConfigValue } from '../../config/config-value.js';
import { checkRequired } from '../../agent/tool-helpers.js';
import { turnContext } from '../../agent/turn-context.js';
import { currentAddress } from '../../agent/v2/turn-address.js';
import { conversationFor, recordDelivery } from '../../agent/v2/deliveries.js';
import { insertMessage } from '../../memory/message-store.js';
import { RAISE_TO_OWNER_INTENT } from '../../memory/origin-intents.js';
import { broadcast } from '../../gateway/ws.js';
import { queueEmbedding } from '../../memory/embeddings.js';
import { recordVaultUse } from '../../vault/store.js';
import { getPresence } from '../presence.js';
import { initiativeOn, ownerDoors, replyGoesElsewhere } from '../owner-now.js';

/** A ref that already names its kind stands; a bare id becomes the row it names on one read; anything else stays as written. */
function refOf(word: string): string {
  if (/^(msg|vault|work|cal):/.test(word)) return word;
  const db = getDb(), has = (table: string) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(word);
  return has('messages') ? `msg:${word}` : has('vault_entries') ? `vault:${word}` : has('work') ? `work:${word}` : word;
}

/** True the first time one kind of question comes up in a turn and false after it, so the next call of that kind
 *  goes through whatever its wording; no turn means no question. Every such question shares the turn's one set. */
function askOnce(agentId: string, key: string): boolean {
  const bag = turnContext(agentId);
  if (!bag || bag.refusedOnceSigs.has(key)) return false;
  bag.refusedOnceSigs.add(key);
  return true;
}

/** The agent's words for the owner become his dashboard row, its ledger row, and then the live card, in that order:
 *  the card runs the dashboard seam, which writes a delivery of its own, and closes the request of the person this
 *  turn answers unless a `dashboard` row already names this post. */
function postOnDashboard(agentId: string, words: string): void {
  const conversationId = conversationFor({ agentId, tool: 'raise', channel: 'dashboard', outcome: 'delivered' });
  const id = insertMessage({ agentId, role: 'assistant', content: words, conversationId, turnNumber: turnContext(agentId)?.turnNumber ?? null, originIntent: RAISE_TO_OWNER_INTENT }).id;
  recordDelivery({ agentId, tool: 'raise', channel: 'dashboard', outcome: 'delivered', messageId: id, conversationId });
  broadcast({
    type: 'chat:message', agentId,
    message: { id, agentId, role: 'assistant' as const, content: words, conversationId, tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString() },
  });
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

  const address = currentAddress(agentId);
  const elsewhere = replyGoesElsewhere(agentId);
  // The words for the owner are the agent's `message` when it is non-empty text, else none.
  const words = typeof args.message === 'string' && args.message.trim() !== '' ? args.message : null;
  if (door.door === 'dashboard' && elsewhere && words === null) {
    return { content: `Error: your reply on this turn goes to ${address?.name}, not to the dashboard. Put the words for ${getOwnerName()} in message.`, isError: true };
  }
  // The Out question: not on his own turn (he is the one writing it), not with his switch off, and once a turn.
  const outAndNotHisTurn = door.door === 'dashboard' && initiativeOn() && getPresence() === 'away'
    && !(address?.kind === 'person' && address.isOwner);
  const otherDoors = doors.filter((d) => d.door !== 'dashboard');
  let doorsChanged = false;
  if (outAndNotHisTurn) {
    // The door list is saved on every dashboard tell while he is Out and the turn is not his own, asked about or not:
    // the one sentence naming a door that would have reached him is said on the tell where the list changed, not after.
    const list = doors.map((d) => d.door).sort().join(',');
    const saved = getDb().prepare(`SELECT value FROM config WHERE key = 'no_door_said'`).get() as { value: string } | undefined;
    doorsChanged = saved?.value !== list;
    setConfigValue('no_door_said', list);
    if (otherDoors.length > 0 && askOnce(agentId, 'raise|out')) {
      return {
        content: `${getOwnerName()} is Out: not looking at the dashboard. If it can wait, record a commitment with a time;`
          + ` if they should know now, choose one of: ${otherDoors.map((d) => d.door).join(', ')}.`
          + ' Repeat the same call to post it on the dashboard anyway.',
        isError: false,
      };
    }
  }

  const id = uuidv4();
  // created_at is UTC text at one-second resolution, so every later read of a raise's time is unixepoch(created_at) * 1000: a bare column compared with a millisecond number passes every row.
  getDb().prepare(`INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number) VALUES (?, ?, ?, ?, 'told', ?, ?, ?)`)
    .run(id, agentId, args.topic as string, JSON.stringify(refs), door.door, args.why as string, turnContext(agentId)?.turnNumber ?? null);
  queueEmbedding('raise', id, agentId, args.topic as string);
  for (const ref of refs) if (ref.startsWith('vault:')) recordVaultUse([ref.slice('vault:'.length)]);
  if (door.door === 'dashboard') {
    if (elsewhere && words !== null) postOnDashboard(agentId, words);
    const parts = [elsewhere ? `Posted on ${getOwnerName()}'s dashboard.` : `Recorded. Write it to ${getOwnerName()} as your reply on this turn.`];
    const alone = outAndNotHisTurn && otherDoors.length === 0;
    if (alone) {
      parts.push(`Nothing else reaches ${getOwnerName()} on this box.`);
      if (doorsChanged) {
        parts.push('If this could not wait, say so once in your message and name the channel that would have reached them'
          + ' (iMessage, texts or calls through the phone service, mail, or Teams, in Settings > Channels).');
      }
    }
    return { content: parts.join(' '), isError: false };
  }
  return { content: `Recorded; nothing has been sent yet. Send it now with ${door.how}.`, isError: false };
}
