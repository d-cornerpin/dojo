// The not-yet-condensed note: its head, its text, and the rule that a real summary wins over it. A leaf
// module (nothing from the compactor) so the leaf fold need not import `out-of-view.ts`.
// The kind (`summaries.kind`) makes a row a note, never its text. The text carries counts and tool names only,
// so no word an owner, a contact or a tool wrote reaches it.
// One note per row: a real leaf summary over rows a placeholder covers removes them from it; the writer
// only ever covers rows nothing covers.

import { getDb } from '../db/connection.js';
import { getMessagesByIds } from './store.js';
import { channelOfConversation } from './conversations.js';
import { estimateTokens } from './budget.js';
import { parseAssistantContent } from './recall.js';
import type { Message } from '@dojo/shared';

/** The identity of a note: `summaries.kind`, set only by `writeUncondensedPlaceholders`, never the text.
 *  Any other writer of a summary's text (`dag.ts` `updateSummaryContent`) makes it a real leaf. */
export const UNCONDENSED_KIND = 'uncondensed';
export const UNCONDENSED_PLACEHOLDER_HEAD = '[Not yet condensed]';

/** The only words a note uses to say where its messages came from. Own-property lookups only. */
const CHANNEL_WORDS: Readonly<Record<string, string>> = {
  dashboard: 'the dashboard conversation', voice: 'a voice conversation', phone: 'a phone call',
  imessage: 'an iMessage conversation', sms: 'a text-message conversation', email: 'an email conversation',
  telegram: 'a Telegram conversation', slack: 'a Slack conversation', a2a: 'an agent thread',
};
const LANE_WORDS: Readonly<Record<string, string>> = {
  owner: "the owner's conversation", a2a: 'an agent thread', events: 'engine notices',
};
const wordFor = (table: Readonly<Record<string, string>>, key: string | null | undefined): string | undefined =>
  key && Object.hasOwn(table, key) ? table[key] : undefined;

function whereFrom(rows: readonly Message[]): string {
  const words = new Set<string>();
  for (const m of rows) {
    const channel = channelOfConversation((m as { conversationId?: string | null }).conversationId);
    words.add(wordFor(CHANNEL_WORDS, channel) ?? wordFor(LANE_WORDS, (m as { lane?: string | null }).lane) ?? "this agent's own work");
  }
  const list = [...words];
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.length} conversations`;
}

function stamp(at: unknown): string {
  const d = new Date(typeof at === 'number' ? at : String(at));
  return Number.isNaN(d.getTime()) ? 'an unrecorded time' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** A tool name is listed only when it is a plain identifier, so no argument text or prose can pass as one. */
const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;
/** The tools that ran across `rows`, most used first, ties alphabetical, at most eight names. */
function toolTally(rows: readonly Message[]): string {
  const counts = new Map<string, number>();
  for (const m of rows) {
    if (m.role !== 'assistant') continue;
    for (const call of parseAssistantContent(m.content).toolCalls) {
      if (TOOL_NAME.test(call.name)) counts.set(call.name, (counts.get(call.name) ?? 0) + 1);
    }
  }
  const listed = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
    .map(([name, count]) => `${name} x${count}`);
  return listed.length === 0 ? '' : ` Tools used: ${listed.join(', ')}.`;
}

export function placeholderText(rows: readonly Message[]): string {
  const n = rows.length;
  const first = stamp(rows[0]?.createdAt);
  const last = stamp(rows[n - 1]?.createdAt);
  const owners = rows.filter((m) => m.origin?.kind === 'user' && m.origin.relation === 'owner').length;
  const share = owners === 0 ? '.' : `: ${owners} from the owner.`;
  return `${UNCONDENSED_PLACEHOLDER_HEAD} ${n} message${n === 1 ? '' : 's'} from ${whereFrom(rows)}, `
    + `${first}${last !== first ? ` to ${last}` : ''}${share}`
    + toolTally(rows)
    + ' The originals are kept and searchable.';
}

/** A real leaf summary now covers `messageIds`: remove them from every placeholder (emptied ones go). */
export function supersedeUncondensedPlaceholders(agentId: string, messageIds: readonly string[]): number {
  if (messageIds.length === 0) return 0;
  const db = getDb();
  const ids = [...messageIds];
  const marks = ids.map(() => '?').join(',');
  const notes = (db.prepare(
    `SELECT DISTINCT sm.summary_id AS id FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id
      WHERE s.agent_id = ? AND s.kind = ? AND sm.message_id IN (${marks})`,
  ).all(agentId, UNCONDENSED_KIND, ...ids) as Array<{ id: string }>).map((r) => r.id);
  for (const id of notes) {
    db.transaction(() => {
      db.prepare(`DELETE FROM summary_messages WHERE summary_id = ? AND message_id IN (${marks})`).run(id, ...ids);
      const left = (db.prepare('SELECT message_id AS m FROM summary_messages WHERE summary_id = ?').all(id) as Array<{ m: string }>).map((r) => r.m);
      if (left.length === 0) {
        db.prepare('DELETE FROM summary_parents WHERE summary_id = ? OR parent_id = ?').run(id, id);
        db.prepare('DELETE FROM summaries WHERE id = ?').run(id);
        return;
      }
      const rows = getMessagesByIds(left);
      const text = placeholderText(rows);
      db.prepare('UPDATE summaries SET content = ?, token_count = ?, earliest_at = ?, latest_at = ?, descendant_count = ? WHERE id = ?')
        .run(text, estimateTokens(text), rows[0]?.createdAt ?? '', rows[rows.length - 1]?.createdAt ?? '', rows.length, id);
    })();
  }
  return notes.length;
}
