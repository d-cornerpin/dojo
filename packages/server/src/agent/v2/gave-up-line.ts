// THE DOJO'S LINE TO A PERSON WHOSE REQUEST IT GAVE UP, and where any engine line to a request's person goes.

import { OWNER_ALERT_DOJO_PREFIX, type InboundMeta } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { afterCommit } from '../../db/unit.js';
import { getMessagesByIds } from '../../memory/store.js';
import { postAgentNotice } from '../agent-notice.js';
import { queueReply } from './deliveries.js';
import { replyAddressFor, type ReplyAddress } from './channel-sender.js';

/** Where the Dojo writes back to a request's person, from the request's inbound record; no address: the dashboard or a call. */
export function whereTheyWrote(inboundMeta: string): { meta: Partial<InboundMeta>; address: ReplyAddress | null } {
  const meta = JSON.parse(inboundMeta) as Partial<InboundMeta>;
  return { meta, address: meta.channel ? replyAddressFor({ ...meta, channel: meta.channel }) : null };
}

export const askRootOf = (askRootId: string, conversationId: string | null) => ({ kind: 'ask' as const, id: askRootId, sourceMessageId: askRootId, conversationId });

/** The Dojo gave a request up: whoever wrote it hears so once, on the channel they wrote on, and the agent is told. Nothing
 *  goes where silence is an answer (another Dojo's agent, a mail the agent may leave) or to a dashboard or a call; two
 *  requests of one conversation given up by one turn get one line. In the caller's unit. */
export function tellGaveUp(p: { agentId: string; agentName: string; rootId: string; conversationId: string | null; turnNumber: number | null; about: string | null }): void {
  const [message] = getMessagesByIds([p.rootId]);
  if (!message?.inboundMeta) return;
  const { meta, address } = whereTheyWrote(message.inboundMeta);
  if (!address || address.toAgent || (address.channel === 'email' && (!address.fromOwner || meta.chatType === 'group'))) return;
  if (getDb().prepare(`SELECT 1 FROM deliveries WHERE agent_id = ? AND tool = 'gave-up' AND (root_id = ? OR (turn_number = ? AND conversation_id = ?))`)
    .get(p.agentId, p.rootId, p.turnNumber, p.conversationId)) return;
  const text = `${OWNER_ALERT_DOJO_PREFIX} ${p.agentName} couldn't answer your message${p.about ? ` ("${p.about}")` : ''}. Please send it again if you still need an answer.`;
  if (!queueReply({ agentId: p.agentId, turnNumber: p.turnNumber, root: askRootOf(p.rootId, p.conversationId), text, address, kind: 'gave-up' })) return;
  afterCommit(() => postAgentNotice({ toAgentId: p.agentId, fromName: 'Dojo message sent', selfIntro: false,
    brief: `The Dojo itself (not you) is sending ${address.to ?? 'the owner'} this by ${address.channel}, because their message got no answer from you: "${text}" Do not repeat it or claim it as your own words.` }));
}
