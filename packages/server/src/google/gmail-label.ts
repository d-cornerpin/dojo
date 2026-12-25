// The `gmail_label` executor. A call that changes nothing is refused. One message or conversation is
// resolved by gmail-archive.ts. `message_ids` go through batchModify in chunks of 1,000 (its maximum);
// `thread_ids` go one threads.modify each (no thread batch). A failed chunk does not stop the others, and
// the Error names the ids NOT changed. A batch archive (INBOX removed, no this_message_only) takes each
// message's whole conversation (one threads.modify per distinct thread) and puts any other label change on
// the messages named; a message whose conversation cannot be found is named as NOT changed. `query` acts on
// every message of a search: the first call tells their number, a call that names that number changes them.

import { googleRead, googleWrite } from './client.js';
import { conversationOf, resolveGmailLabelTarget } from './gmail-archive.js';
import { BATCH_MODIFY_IDS } from './gmail-limits.js';
import type { FoundMessage } from './measure-count.js';

/** The refusal for a call with nothing to add and nothing to remove. */
export const NOTHING_TO_CHANGE =
  'Error: nothing to change. Pass add_labels and/or remove_labels (arrays of label names). ' +
  'Target one message with message_id, several with message_ids, a conversation with thread_id, several with thread_ids, a whole search with query. ' +
  'Any other argument name is not read by this tool.';

/** The plain failure text; a bare Gmail 400 gets its remedy from `tools/error-remedies.ts`, which the
 *  engine appends to the failing result. */
export function labelFailureText(error: string | undefined): string {
  return `Error modifying labels: ${error}`;
}

// Gmail's modify calls take label IDs only, but the tool tells the agent to pass a custom label's NAME.
// Gmail's system labels are a fixed set and are their own ids. Anything else (a custom id such as Label_123,
// or a custom NAME, which may well be all capitals: "URGENT", "TODO") is looked up in the account's label list.
const SYSTEM_LABELS = new Set([
  'INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'UNREAD', 'STARRED', 'IMPORTANT', 'CHAT',
  'CATEGORY_PERSONAL', 'CATEGORY_SOCIAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS',
]);

/** Turn custom label names into this account's label ids (an exact id first, then an exact name, then a name in any case). A label that matches nothing, or a label list that cannot be read, is left as given so Gmail's own refusal (and its remedy) still applies. */
async function labelIdsFor(labels: string[], gmailBase: string, agentId: string, agentName: string, slot: string): Promise<string[]> {
  if (labels.every((l) => SYSTEM_LABELS.has(l))) return labels;
  const listed = await googleRead(`${gmailBase}/labels`, agentId, agentName, 'gmail_label', {}, slot);
  const all = (listed?.ok ? (listed.data as { labels?: Array<{ id: string; name: string }> } | null)?.labels : undefined) ?? [];
  return labels.map((l) => {
    if (SYSTEM_LABELS.has(l)) return l;
    return all.find((x) => x.id === l)?.id ?? all.find((x) => x.name === l)?.id ?? all.find((x) => x.name.toLowerCase() === l.toLowerCase())?.id ?? l;
  });
}

/** Every message of the search when `count` is their number; otherwise the text that tells the number, nothing changed. */
async function messagesOfSearch(
  query: string, count: unknown, agentId: string, agentName: string, slot: string,
): Promise<FoundMessage[] | string> {
  const { listGmailSearch } = await import('./measure-count.js');
  const found = await listGmailSearch(query, slot, agentId, agentName, 'gmail_label:search');
  if (!found.ok) return `Error: could not read the whole search (${found.error}), so nothing was changed.`;
  const n = found.messages.length;
  if (n > 0 && count === n) return found.messages;
  const size = n === 0 ? 'no message'
    : `${plural(n, 'message', 'messages')} in ${plural(new Set(found.messages.map((m) => m.threadId)).size, 'conversation', 'conversations')}`;
  const told = typeof count === 'number';
  return `${told ? 'Error: the' : 'The'} search "${query}" matches ${size}${told ? ` now, not ${count}` : ''}. Nothing was changed.` +
    (n === 0 ? '' : ` If all of these are what you were asked to change, call again with the same arguments and count=${n}.`);
}

export async function executeGmailLabel(
  args: Record<string, unknown>,
  gmailBase: string,
  agentId: string,
  agentName: string,
  slot: string,
): Promise<string> {
  const askedAdd = (args.add_labels as string[]) ?? [];
  const askedRemove = (args.remove_labels as string[]) ?? [];
  if (askedAdd.length === 0 && askedRemove.length === 0) return NOTHING_TO_CHANGE;
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (query && [args.message_id, args.message_ids, args.thread_id, args.thread_ids].some((v) => idList([v].flat()).length > 0)) {
    return 'Error: pass query (a whole search) or ids, not both. Nothing was changed.';
  }
  const found = query ? await messagesOfSearch(query, args.count, agentId, agentName, slot) : undefined;
  if (typeof found === 'string') return found;
  const resolved = await labelIdsFor([...askedAdd, ...askedRemove], gmailBase, agentId, agentName, slot);
  const addLabels = resolved.slice(0, askedAdd.length);
  const removeLabels = resolved.slice(askedAdd.length);

  const messageIds = found ? found.map((m) => m.id) : idList(args.message_ids);
  const threadIds = idList(args.thread_ids);
  // An archive of one message that changes other labels too is two writes with two scopes: the batch path splits them.
  const mixedArchive = isArchive(removeLabels) && (addLabels.length > 0 || removeLabels.length > 1)
    && args.this_message_only !== true && !args.thread_id && typeof args.message_id === 'string' && args.message_id !== '';
  if (messageIds.length > 0 || threadIds.length > 0 || mixedArchive) {
    return executeBatch(args, gmailBase, addLabels, removeLabels, messageIds, threadIds, agentId, agentName, slot, found);
  }

  const target = await resolveGmailLabelTarget(args, gmailBase, agentId, agentName, slot);
  if (!target.ok) return target.error;

  const result = await googleWrite('POST', target.url, { addLabelIds: addLabels, removeLabelIds: removeLabels }, agentId, agentName, 'gmail_label', { messageId: target.messageId, threadId: target.threadId, addLabels, removeLabels }, undefined, slot);
  if (!result.ok) return labelFailureText(result.error);
  if (!target.conversation) return `Labels updated on message ${target.messageId}`;
  const count = (result.data as { messages?: unknown[] } | null)?.messages?.length;
  return `Labels updated on the WHOLE conversation ${target.threadId}${count ? ` (${count} message${count === 1 ? '' : 's'})` : ''}. To change only one message next time, pass message_id with this_message_only=true.`;
}

const idList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
const isArchive = (removes: string[]): boolean => removes.some((l) => String(l).toUpperCase() === 'INBOX');
const unique = (xs: string[]): string[] => [...new Set(xs)];
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The two sentences of a partial-apply failure; the first also tells a change made by search. The writer
 *  (`executeBatch`) and the reader (`appliedKeysOf`) share these constants so they cannot drift. */
export const APPLIED_PHRASE = 'The change WAS applied to ';
export const NOT_CHANGED_PHRASE = '\nIt was NOT changed on ';

async function executeBatch(
  args: Record<string, unknown>,
  gmailBase: string,
  addLabels: string[],
  removeLabels: string[],
  messageIds: string[],
  threadIds: string[],
  agentId: string,
  agentName: string,
  slot: string,
  /** The messages come from a search, which names each one's conversation. */
  searched?: FoundMessage[],
): Promise<string> {
  let messages = unique([...messageIds, ...idList([args.message_id])]);
  const threads = unique([...threadIds, ...idList([args.thread_id])]);
  const labelBody = { addLabelIds: addLabels, removeLabelIds: removeLabels };
  const doneMessages: string[] = [];
  const doneThreads: string[] = [];
  const failedMessages: string[] = [];
  const failedThreads: string[] = [];
  const errors: string[] = [];

  // An archive widens each named message to its whole conversation; only the INBOX removal goes that far.
  const widened = isArchive(removeLabels) && args.this_message_only !== true && messages.length > 0;
  const ownRemoves = widened ? removeLabels.filter((l) => l.toUpperCase() !== 'INBOX') : removeLabels;
  const splits = widened && (addLabels.length > 0 || ownRemoves.length > 0);
  const archivedOnly: string[] = [];
  if (widened) {
    const found: string[] = [];
    const known = new Map(searched?.map((m) => [m.id, m]));
    for (const id of messages) {
      const got = known.get(id) ?? await conversationOf(id, gmailBase, agentId, agentName, slot);
      if ('error' in got) { failedMessages.push(id); errors.push(`could not find the conversation for message ${id} (${got.error})`); }
      else { found.push(id); archivedOnly.push(got.threadId); }
    }
    messages = splits ? found : [];
  }

  for (let i = 0; i < messages.length; i += BATCH_MODIFY_IDS) {
    const chunk = messages.slice(i, i + BATCH_MODIFY_IDS);
    const r = await googleWrite('POST', `${gmailBase}/messages/batchModify`, { ids: chunk, addLabelIds: addLabels, removeLabelIds: ownRemoves }, agentId, agentName, 'gmail_label', { messageIds: chunk, addLabels, removeLabels: ownRemoves }, undefined, slot);
    if (r.ok) doneMessages.push(...chunk);
    else { failedMessages.push(...chunk); errors.push(r.error ?? 'unknown error'); }
  }
  // A conversation named by the caller takes every change; one reached through a message only leaves the inbox.
  for (const threadId of unique([...threads, ...archivedOnly])) {
    const body = splits && !threads.includes(threadId) ? { addLabelIds: [], removeLabelIds: ['INBOX'] } : labelBody;
    const r = await googleWrite('POST', `${gmailBase}/threads/${encodeURIComponent(threadId)}/modify`, body, agentId, agentName, 'gmail_label', { threadId, addLabels: body.addLabelIds, removeLabels: body.removeLabelIds }, undefined, slot);
    if (r.ok) doneThreads.push(threadId);
    else { failedThreads.push(threadId); errors.push(r.error ?? 'unknown error'); }
  }

  const done: string[] = [];
  if (doneMessages.length) done.push(`${plural(doneMessages.length, 'message', 'messages')} (ids ${doneMessages.join(', ')})`);
  if (doneThreads.length) done.push(`${plural(doneThreads.length, 'conversation', 'conversations')} (thread ids ${doneThreads.join(', ')})`);
  const archivesMessages = doneMessages.length > 0 && isArchive(ownRemoves);
  if (errors.length === 0) {
    // A call by search names no ids: the ledger reads them from this sentence.
    return `${searched ? APPLIED_PHRASE : 'Labels updated on '}${done.join(' and ')}.` +
      (widened ? ' Archived as the WHOLE conversation of each message named; to archive only the messages themselves, pass this_message_only=true.' : '')
      + (splits ? ' The other label changes went to the messages named only.' : '')
      + (archivesMessages ? ' Each message was changed on its own; other messages in the same conversations keep their labels (use thread_ids to change whole conversations).' : '');
  }

  const notDone: string[] = [];
  if (failedMessages.length) notDone.push(`${plural(failedMessages.length, 'message', 'messages')} (ids ${failedMessages.join(', ')})`);
  if (failedThreads.length) notDone.push(`${plural(failedThreads.length, 'conversation', 'conversations')} (thread ids ${failedThreads.join(', ')})`);
  // The same labels sent again for a conversation reached through a message would change all of it; a search splits them again by itself.
  const inboxOnly = splits && !searched ? failedThreads.filter((t) => !threads.includes(t)) : [];
  return (
    labelFailureText(unique(errors).join('; ')) +
    (done.length ? `\n${APPLIED_PHRASE}${done.join(' and ')}.` : '') +
    `${NOT_CHANGED_PHRASE}${notDone.join(' and ')}; ${searched ? 'make the same call again: what is done already stays as it is' : 'retry those'}.` +
    (inboxOnly.length ? ` On thread ids ${inboxOnly.join(', ')} only the INBOX removal is missing: retry them with remove_labels ["INBOX"] alone, not with the other labels.` : '')
  );
}

/** The ids a partial-apply failure or a change made by search says WERE applied, as ledger keys (`gmail:msg:<id>`,
 *  `gmail:thread:<id>`), in text order. Null when the text claims nothing was applied.
 *  The engine sets `isError` from the first word (agent/tools/index.ts), so a call that
 *  changed 1,000 of 1,250 ids is an Error result; this is how what it DID changed is
 *  recovered for the task ledger (work/ledger-store.ts). */
export function appliedKeysOf(content: string): string[] | null {
  const at = content.indexOf(APPLIED_PHRASE);
  if (at === -1) return null;
  const from = at + APPLIED_PHRASE.length;
  const end = content.indexOf(NOT_CHANGED_PHRASE, from);
  const applied = content.slice(from, end === -1 ? undefined : end);
  const keys: string[] = [];
  for (let pos = 0; pos < applied.length; ) {
    const t = applied.indexOf('(thread ids ', pos);
    const m = applied.indexOf('(ids ', pos);
    const g = t === -1 ? m : m === -1 ? t : Math.min(t, m); // "(thread ids " before "(ids "
    if (g === -1) break;
    const thread = g === t;
    const open = (thread ? '(thread ids ' : '(ids ').length;
    const body = applied.slice(g + open);
    const close = body.indexOf(')');
    if (close === -1) break;
    for (const id of body.slice(0, close).split(', ').map((x) => x.trim())) {
      if (id) keys.push(`${thread ? 'gmail:thread' : 'gmail:msg'}:${id}`);
    }
    pos = g + open + close + 1;
  }
  return keys;
}
