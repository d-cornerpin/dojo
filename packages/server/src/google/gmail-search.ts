// Gmail search: one page of results plus the next page's token. `messages.list` returns at most 500 ids a
// page, so `page_token` goes in and the next one comes out as a line the model can copy.

import { googleRead } from './client.js';
import { gmailHeader } from './gmail-attachments.js';
import { formatTimeForAgent, parseFlexibleTime } from '../services/format-time.js';
import { gmailSnippetText, parseAddressList, type ThreadMail } from '../services/mail-inbound-facts.js';
import { outsideSpan } from '../tools/external-content.js';
import { compactCountNote } from '../agent/tool-helpers.js';
import { MORE_MAY_MATCH } from '../agent/tool-outcome.js';

export const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** An email Date header formatted through formatTimeForAgent, so every tool shows the same dual-format string. */
export function fmtEmailDate(rfc2822: string): string {
  if (!rfc2822) return '';
  const parsed = parseFlexibleTime(rfc2822);
  return parsed ? formatTimeForAgent(parsed) : rfc2822;
}

export interface GoogleMailFetchItem {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  dateDisplay: string;
  dateSortMs: number;
  snippet: string;
  /** Read-state is not fetched by Gmail search; left undefined (unknown). */
  read: boolean | undefined;
}

/**
 * Search one account's Gmail. `total` is the raw match count on THIS page (pre-detail-fetch).
 * `unfetched` lists the ids whose per-message detail fetch failed; they are NOT in `items`.
 */
export async function searchMailForAccount(
  accountId: string,
  query: string,
  maxResults: number,
  agentId: string,
  agentName: string,
  pageToken?: string,
): Promise<{ ok: true; total: number; items: GoogleMailFetchItem[]; unfetched: string[]; nextPageToken?: string } | { ok: false; error: string }> {
  const listUrl = `${GMAIL_BASE}/messages?q=${encodeURIComponent(query)}&maxResults=${maxResults}` +
    (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
  const result = await googleRead(listUrl, agentId, agentName, 'gmail_search', { query, maxResults, pageToken }, accountId);
  if (!result.ok) return { ok: false, error: result.error ?? 'unknown error' };

  const data = result.data as { messages?: Array<{ id: string; threadId: string }>; nextPageToken?: string };
  // An empty page can still carry a nextPageToken; dropping it would end a sweep early.
  if (!data?.messages || data.messages.length === 0) return { ok: true, total: 0, items: [], unfetched: [], nextPageToken: data?.nextPageToken || undefined };

  const items: GoogleMailFetchItem[] = [];
  const unfetched: string[] = [];
  for (const msg of data.messages.slice(0, maxResults)) {
    const detailUrl = `${GMAIL_BASE}/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`;
    const detail = await googleRead(detailUrl, agentId, agentName, 'gmail_read', { messageId: msg.id }, accountId);
    if (detail.ok) {
      const msgData = detail.data as { id: string; snippet: string; payload?: { headers?: Array<{ name: string; value: string }> } };
      const headers = msgData?.payload?.headers ?? [];
      const from = gmailHeader(headers, 'From') ?? '';
      const to = gmailHeader(headers, 'To') ?? '';
      const subject = gmailHeader(headers, 'Subject') ?? '(no subject)';
      const date = gmailHeader(headers, 'Date') ?? '';
      const snippet = gmailSnippetText(msgData?.snippet);
      const parsed = date ? parseFlexibleTime(date) : null;
      items.push({ id: msg.id, threadId: msg.threadId, from, to, subject, dateDisplay: fmtEmailDate(date), dateSortMs: parsed ? parsed.getTime() : 0, snippet, read: undefined });
    } else {
      unfetched.push(msg.id);
    }
  }
  return { ok: true, total: data.messages.length, items, unfetched, nextPageToken: data.nextPageToken || undefined };
}

/** Who wrote each mail of a conversation and when, drafts left out. */
export async function readGmailThread(threadId: string, ctx: { agentId: string; agentName: string; slot: string }): Promise<{ ok: true; mails: ThreadMail[] } | { ok: false; error: string }> {
  const names = ['From', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence'].map((h) => `&metadataHeaders=${h}`).join('');
  const r = await googleRead(`${GMAIL_BASE}/threads/${encodeURIComponent(threadId)}?format=metadata${names}`, ctx.agentId, ctx.agentName, 'gmail_read', { threadId }, ctx.slot);
  if (!r.ok) return { ok: false, error: r.error ?? 'unknown error' };
  const data = r.data as { messages?: Array<{ id: string; internalDate?: string; labelIds?: string[]; payload?: { headers?: ThreadMail['headers'] } }> } | null;
  return { ok: true, mails: (data?.messages ?? []).filter((m) => !m.labelIds?.includes('DRAFT')).map((m) => {
    const headers = m.payload?.headers ?? [];
    return { id: m.id, from: parseAddressList(gmailHeader(headers, 'From'))[0]?.address ?? '', at: Number(m.internalDate), headers };
  }) };
}

export async function executeGmailSearch(
  /** The name the tool was called by, so the next calls it prints reach the same mailbox. */
  toolName: string,
  args: Record<string, unknown>,
  slot: string,
  acctLabel: string | null,
  agentId: string,
  agentName: string,
): Promise<string> {
  const query = args.query as string;
  const maxResults = (args.max_results as number) ?? 10;
  const verbose = args.verbose as boolean | undefined;
  const pageToken = typeof args.page_token === 'string' && args.page_token ? args.page_token : undefined;

  const fetched = await searchMailForAccount(slot, query, maxResults, agentId, agentName, pageToken);
  if (!fetched.ok) return `Error searching Gmail: ${fetched.error}`;

  // The SAME query run against every OTHER connected mailbox,
  // counts only, so a single-mailbox search never reads as the whole picture.
  const { otherMailboxesCountSection } = await import('../tools/unified-read.js');
  const others = await otherMailboxesCountSection({ provider: 'google', accountId: slot }, query, 0, agentId, agentName);

  const v = toolName.startsWith('user_') ? 'user_' : '';
  const accountArg = typeof args.account === 'string' && args.account ? `, account="${args.account}"` : '';
  const inAcct = acctLabel ? ` in ${acctLabel}` : '';
  const paging = fetched.nextPageToken
    ? `\n\nnext_page_token: ${fetched.nextPageToken}\n${MORE_MAY_MATCH}: re-call with page_token="${fetched.nextPageToken}"${accountArg}`
    : '';
  // Failed detail fetches must stay visible: name the ids so the worker can read them itself.
  const note = fetched.unfetched.length > 0
    ? `\n\nNote: ${fetched.unfetched.length} of ${fetched.total} messages on this page could not be fetched and are not shown (ids ${fetched.unfetched.join(', ')}); read one with ${v}gmail_read(message_id=<id>${accountArg}) or search again.`
    : '';
  if (fetched.total === 0) return `No emails found matching that query${inAcct}${paging ? ' on this page' : ''}.${paging}` + others;

  const details: string[] = fetched.items.map(it => {
    if (verbose) {
      return `ID: ${it.id}\nFrom: ${it.from}\nTo: ${it.to}\nSubject: ${it.subject}\nDate: ${it.dateDisplay}\nSnippet: ${it.snippet}\n`;
    }
    // Compact: one line per email, To dropped, snippet capped to 200 chars.
    const shortSnippet = it.snippet.length > 200 ? it.snippet.slice(0, 200) + '…' : it.snippet;
    return `- ${it.dateDisplay} | ${it.from}: ${it.subject}\n  ID: ${it.id} | ${shortSnippet}`;
  });

  if (details.length === 0) return `Found ${fetched.total} email(s)${inAcct} but could not fetch details.${paging}${note}` + others;
  // Only the emails are outside text; the paging line, notes, counts and re-call hints are the platform's.
  const header = `Found ${fetched.total} email(s)${inAcct}:\n\n${details.map((item) => outsideSpan(item)).join(verbose ? '\n---\n' : '\n')}${paging}${note}`;
  if (verbose) return header + others;
  return `${header}\n\n${compactCountNote(details.length)}. For full body of one: ${v}gmail_read(message_id=<id>${accountArg}). For To/CC + full snippet on every result: re-call ${toolName} with verbose=true.${others}`;
}
