// Which Gmail object a `gmail_label` call acts on. thread_id acts on that conversation. Archiving
// (removing INBOX) from a message_id acts on the message's WHOLE conversation, because a thread stays
// in the inbox while any message in it carries INBOX; its thread id is looked up, and a failed lookup
// is an error, never a silent one-message change. Any other label change, or this_message_only, acts
// on that one message.

import { googleRead } from './client.js';

export type LabelTarget =
  | { ok: true; url: string; conversation: boolean; messageId?: string; threadId?: string }
  | { ok: false; error: string };

/** The conversation a message belongs to, or why it could not be found. */
export async function conversationOf(
  messageId: string, gmailBase: string, agentId: string, agentName: string, slot: string,
): Promise<{ threadId: string } | { error: string }> {
  const got = await googleRead(`${gmailBase}/messages/${encodeURIComponent(messageId)}?format=minimal`, agentId, agentName, 'gmail_label:thread_lookup', { messageId }, slot);
  const threadId = (got.data as { threadId?: string } | null)?.threadId;
  return got.ok && threadId ? { threadId } : { error: got.error ?? 'no thread id returned' };
}

export async function resolveGmailLabelTarget(
  args: Record<string, unknown>,
  gmailBase: string,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<LabelTarget> {
  const messageId = typeof args.message_id === 'string' && args.message_id ? args.message_id : undefined;
  const threadId = typeof args.thread_id === 'string' && args.thread_id ? args.thread_id : undefined;
  if (!messageId && !threadId) return { ok: false, error: 'Error: pass message_id (one email) or thread_id (a whole conversation), message_ids / thread_ids for several, or query for a whole search.' };
  if (messageId && threadId) return { ok: false, error: 'Error: pass message_id or thread_id, not both.' };
  const modify = (kind: 'threads' | 'messages', id: string) => `${gmailBase}/${kind}/${encodeURIComponent(id)}/modify`;
  if (threadId) return { ok: true, url: modify('threads', threadId), conversation: true, threadId };

  const removes = (args.remove_labels as string[] | undefined) ?? [];
  const archives = removes.some((l) => String(l).toUpperCase() === 'INBOX');
  if (!archives || args.this_message_only === true) {
    return { ok: true, url: modify('messages', messageId!), conversation: false, messageId };
  }
  const found = await conversationOf(messageId!, gmailBase, agentId, agentName, slot);
  if ('error' in found) {
    return {
      ok: false,
      error: `Error: could not find the conversation for message ${messageId} (${found.error}), so nothing was archived. ` +
        'Retry, or pass this_message_only=true to archive just that one message.',
    };
  }
  return { ok: true, url: modify('threads', found.threadId), conversation: true, messageId, threadId: found.threadId };
}
