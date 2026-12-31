// Whether a mail reply already went: the sent mail of the thread it answers, since the reply was written. Asked before
// a later try, because the provider can take a mail and its answer never arrive.
import { resolveGoogleAccountForTool } from '../google/accounts.js';
import { googleRead } from '../google/client.js';
import { GMAIL_BASE } from '../google/gmail-search.js';
import { resolveMicrosoftAccountForTool } from '../microsoft/accounts.js';
import { msGraphRead } from '../microsoft/client.js';
import { readAllPages } from '../microsoft/graph-pages.js';
import { odataQuoted } from '../microsoft/odata.js';
import { isARecordedSend } from '../receipts/store.js';
import { gmailSnippetText } from './mail-inbound-facts.js';

/** A sent mail of the thread: the id its receipt holds, when, and the opening of what it says. */
interface SentMail { id: string; at: number; preview: string }

/** A provider's clock and this Mac's may differ by a little. */
const CLOCK_SLACK_MS = 5_000;
/** Enough of the opening to know the reply by, and no more than a provider's preview holds. */
const OPENING = 60;
const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}\p{S}]/gu, '').toLowerCase();

async function gmailSent(agentId: string, messageId: string, account: string | null): Promise<SentMail[] | null> {
  const found = resolveGoogleAccountForTool('agent', account ?? undefined);
  if ('error' in found) return null;
  const read = (path: string) => googleRead(`${GMAIL_BASE}/${path}`, agentId, agentId, 'gmail_read', { messageId }, found.account.id);
  const original = await read(`messages/${encodeURIComponent(messageId)}?format=minimal`);
  const threadId = (original.data as { threadId?: string } | null)?.threadId;
  if (!original.ok || !threadId) return null;
  const thread = await read(`threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=Subject`);
  if (!thread.ok) return null;
  const mails = (thread.data as { messages?: Array<{ id?: string; internalDate?: string; labelIds?: string[]; snippet?: string }> } | null)?.messages ?? [];
  return mails.filter((m) => m.labelIds?.includes('SENT')).map((m) => ({ id: m.id ?? '', at: Number(m.internalDate), preview: gmailSnippetText(m.snippet) }));
}

async function outlookSent(agentId: string, messageId: string, account: string | null): Promise<SentMail[] | null> {
  const found = resolveMicrosoftAccountForTool('agent', account ?? undefined);
  if ('error' in found) return null;
  const slot = found.account.id;
  const original = await msGraphRead(`me/messages/${encodeURIComponent(messageId)}?$select=conversationId`, agentId, agentId, 'outlook_read', { messageId }, slot);
  const conversationId = (original.data as { conversationId?: string } | null)?.conversationId;
  if (!original.ok || !conversationId) return null;
  const sent = await readAllPages<{ internetMessageId?: string; sentDateTime?: string; bodyPreview?: string }>(
    `me/mailFolders/sentitems/messages?$filter=${encodeURIComponent('conversationId eq ')}'${odataQuoted(conversationId)}'&$select=internetMessageId,sentDateTime,bodyPreview`,
    agentId, agentId, 'outlook_read', { messageId }, slot);
  return sent.ok ? sent.value.map((m) => ({ id: m.internetMessageId ?? '', at: Date.parse(m.sentDateTime ?? ''), preview: m.bodyPreview ?? '' })) : null;
}

/** The id of the sent mail that is this reply; one that is another recorded send is not. */
export async function mailReplyInSent(
  agentId: string, reply: { service: 'gmail' | 'outlook' | null; messageId: string; account: string | null }, text: string, sinceMs: number,
): Promise<{ id: string } | 'absent' | 'unreadable'> {
  try {
    const mails = await (reply.service === 'gmail' ? gmailSent : outlookSent)(agentId, reply.messageId, reply.account);
    if (!mails) return 'unreadable';
    const opening = lettersOf(text).slice(0, OPENING);
    return mails.find((m) => m.at >= sinceMs - CLOCK_SLACK_MS && lettersOf(m.preview).startsWith(opening) && !isARecordedSend(agentId, m.id)) ?? 'absent';
  } catch {
    return 'unreadable';
  }
}
