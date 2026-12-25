// A whole Gmail search, every page, ids only: the counter behind a task's measure (work/measure.ts) and
// the set a `gmail_label` call by search acts on.
//
// The counter reads the mailbox the agent's own `gmail_search` / `user_gmail_search` would read (the same
// kind, the agent's account or the user's, and the same account resolver), so the count the
// engine holds the task to is the count the agent would see if it ran the query itself.
import { googleSilentFetch } from './client.js';
import { resolveGoogleAccountForRead } from './accounts.js';
import { logGoogleActivity } from './activity-log.js';
import { GMAIL_BASE } from './gmail-search.js';
import type { GoogleAccountKind } from './accounts.js';

const PAGE = 500;   // Gmail's documented maximum for messages.list

export interface FoundMessage { id: string; threadId: string }

/** Every message the query matches in one mailbox, or an error: never a part of them. */
export async function listGmailSearch(
  query: string, slot: string, agentId: string, agentName: string, action: string,
): Promise<{ ok: true; messages: FoundMessage[] } | { ok: false; error: string }> {
  const messages: FoundMessage[] = [];
  let pages = 0;
  let pageToken: string | undefined;
  let lastEndpoint = '';
  let failure: string | undefined;
  do {
    const url = `${GMAIL_BASE}/messages?q=${encodeURIComponent(query)}&maxResults=${PAGE}&fields=${encodeURIComponent('messages(id,threadId),nextPageToken')}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const r = await googleSilentFetch('GET', url, undefined, undefined, slot, agentId);
    pages += 1;
    lastEndpoint = r.apiEndpoint;
    if (!r.ok) {
      failure = r.error ?? 'unknown error';
      break;
    }
    const data = r.data as { messages?: FoundMessage[]; nextPageToken?: string } | null;
    messages.push(...(data?.messages ?? []));
    pageToken = data?.nextPageToken;
  } while (pageToken);
  logGoogleActivity({
    agentId, agentName, action, actionType: 'read',
    details: JSON.stringify({ query, pages, count: messages.length, account: slot }),
    gwsCommand: lastEndpoint,
    success: failure === undefined,
    error: failure,
  });
  if (failure !== undefined) return { ok: false, error: failure };
  return { ok: true, messages };
}

/** Counts every message the query matches, in the mailbox the agent's own search would read. */
export async function countGmailSearch(
  args: { query: string; account?: string },
  agentId: string,
  agentName: string,
  kind: GoogleAccountKind = 'agent',
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const resolved = resolveGoogleAccountForRead(kind, args.account);
  if ('error' in resolved) return { ok: false, error: resolved.error };
  const found = await listGmailSearch(args.query, resolved.account.id, agentId, agentName, 'measure_count');
  return found.ok ? { ok: true, count: found.messages.length } : found;
}
