// The busy line: the one line owed to a person who texts while the agent's turn is already running, written off the poll's clock.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { tellAgentWhatDojoSent } from '../agent/dojo-voice.js';
import { activeRuns, agentStartTimes } from '../agent/shared-state.js';
import { turnContext } from '../agent/turn-context.js';
import { realAnswerInConversationSince } from '../work/ask-settlement.js';
import { sqlTime } from '../work/tracker-view.js';
import { withOutboundAsyncIfAbsent } from '../agent/v2/outbound.js';
import { BUSY_ACK_TEXT, holdingLine, jobFor } from '../agent/v2/holding-line.js';
import { findSafeSenderByAddress, recipientKind, isOwnerIMessageRecipient } from './safe-senders.js';
import { sendIMessageText, toldOutcome, getSafeSenders } from './imessage-bridge.js';

const logger = createLogger('imessage');

// Busy-ack: one line per person per running turn that has started a tool, never time-based. The owner's is written in
// the agent's voice and earned again only when the job moved on; anyone else gets the fixed line, no model call.
// Never to another Dojo's agent: it would start a turn on that box.
// agentId -> the running turn (identified by its start timestamp) + per sender: the last line key sent, and whether one is being written
const busyAckState = new Map<string, { turnStartedAt: number; senders: Map<string, { key: string | null; writing: boolean }> }>();

/** How far the running turn's job has gone: the tool rows it has written. */
function toolRowsThisTurn(agentId: string): number {
  const turnNumber = turnContext(agentId)?.turnNumber;
  if (turnNumber === undefined) return 0;
  const row = getDb().prepare(
    `SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND turn_number = ? AND role = 'tool'`,
  ).get(agentId, turnNumber) as { n: number };
  return row.n;
}

export function maybeSendBusyAck(agentId: string, sender: string, conversationId: string | null, texts: string[]): void {
  // A line is due only when a turn is ALREADY running (checked before these texts were dispatched), its first tool
  // has started, and the agent has sent no real answer into this conversation since the turn began. `texts` is what
  // the sender said this pass; only the owner's line reads them, and only through the accepting writer.
  if (!activeRuns.has(agentId)) return;
  const turnStartedAt = agentStartTimes.get(agentId);
  if (!turnStartedAt) return;
  if (turnContext(agentId)?.anyToolStartedThisTurn !== true) return;
  if (realAnswerInConversationSince(agentId, conversationId, sqlTime(turnStartedAt)) !== null) return;
  let st = busyAckState.get(agentId);
  if (!st || st.turnStartedAt !== turnStartedAt) {
    st = { turnStartedAt, senders: new Map<string, { key: string | null; writing: boolean }>() };
    busyAckState.set(agentId, st);
  }
  const key = canonicalContactAddress(sender);
  const senderLine: { key: string | null; writing: boolean } = st.senders.get(key) ?? { key: null, writing: false };
  st.senders.set(key, senderLine);
  // The owner earns a new line within the turn only once the job has moved on (its title and its tool rows); everyone
  // else keeps the constant key: the Dojo's one fixed line per sender per turn, and never a model call for them.
  const forOwner = isOwnerIMessageRecipient(sender);
  const progressKey = forOwner ? `${jobFor(agentId)}|${toolRowsThisTurn(agentId)}` : '';
  if (senderLine.writing || senderLine.key === progressKey) return;
  senderLine.key = progressKey;
  senderLine.writing = true;
  void sendBusyLine(agentId, sender, conversationId, turnStartedAt, forOwner ? texts : null, senderLine);
  // No 'queued' broadcast: the line written off the poll's clock tells the person, and the 30 s heartbeat re-asserts 'working'.
}

/** One busy line, off the poll's clock (never awaited): sent only while that same turn is still running and has
 *  still not answered this conversation. `texts` is given for the owner, whose line the local writer writes in the
 *  agent's voice; anyone else gets the fixed line with no model call. */
async function sendBusyLine(
  agentId: string,
  sender: string,
  conversationId: string | null,
  turnStartedAt: number,
  texts: string[] | null,
  senderLine: { key: string | null; writing: boolean },
): Promise<void> {
  try {
    const line = texts ? await holdingLine(agentId, sender, texts) : { text: BUSY_ACK_TEXT, inAgentVoice: false };
    if (agentStartTimes.get(agentId) !== turnStartedAt) return;
    if (realAnswerInConversationSince(agentId, conversationId, sqlTime(turnStartedAt)) !== null) return;
    const sent = await withOutboundAsyncIfAbsent(
      { agentId, tool: 'busy-ack', channel: 'imessage', recipientId: sender },
      () => sendIMessageText(sender, line.text),
    ).then(toldOutcome, () => 'failed' as const);
    // The log names the sender by kind, never the address, and only for a line that actually went.
    if (sent === 'sent') logger.info('Busy-ack sent: inbound iMessage queued behind a running turn', { agentId, to: recipientKind(sender) });
    await tellAgentWhatDojoSent({ agentId, recipient: sender, text: line.text, inAgentVoice: line.inAgentVoice, why: 'because your turn was still running when their text arrived', sent });
  } finally {
    senderLine.writing = false;
  }
}

// Resolves to the stored safe-sender address so phone punctuation and email case compare equal.
function canonicalContactAddress(address: string): string {
  const match = findSafeSenderByAddress(getSafeSenders(), address);
  return (match?.address ?? address).trim().toLowerCase();
}
