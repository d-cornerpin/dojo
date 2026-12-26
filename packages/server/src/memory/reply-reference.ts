// The owner's message can name the message it answers: the reference is stored on his row, and the agent reads it
// as one line before his words. The quoted words are the agent's own and never part of his message.
import { stripMoodMarker, type InboundMeta, type ReplyReference } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { renderInstant } from './message-stamp.js';
import { labelText } from './row-label.js';

/** What a reply in this chat may name: a shown message of this agent or, in the main agent's chat, of an agent that
 *  has ended. Null for anything else. */
export function replyReference(agentId: string, messageId: string): ReplyReference | null {
  const row = getDb().prepare(
    `SELECT m.content, m.created_at, m.agent_id, a.name, a.status FROM messages m JOIN agents a ON a.id = m.agent_id
      WHERE m.id = ? AND m.role = 'assistant' AND m.lane = 'owner' AND m.retired_at IS NULL
        AND m.display_tier = 'user-visible' AND m.display_kind IN ('agent-text', 'fallback')`,
  ).get(messageId) as { content: string; created_at: number; agent_id: string; name: string; status: string } | undefined;
  const ended = row && row.agent_id !== agentId && row.status === 'terminated' && agentId === getPrimaryAgentId();
  if (!row || (row.agent_id !== agentId && !ended)) return null;
  const text = stripMoodMarker(row.content).replace(/\s+/g, ' ').slice(0, 200);
  return { id: messageId, at: row.created_at, text, from: ended ? row.name : null };
}

/** The line the agent reads before a reply, from the stored reference alone, so it renders the same on every turn. */
export function replyLine(inboundMeta: string | null | undefined): string {
  if (!inboundMeta?.includes('"replyTo"')) return '';
  const { replyTo } = JSON.parse(inboundMeta) as InboundMeta;
  if (!replyTo) return '';
  const whose = replyTo.from === null ? 'In reply to your' : `About ${labelText(replyTo.from, 64)}'s`;
  return `\n${whose} message of ${renderInstant(replyTo.at)}: "${labelText(replyTo.text, 80)}"\n`;
}
