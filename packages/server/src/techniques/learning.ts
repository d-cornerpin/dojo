// The nightly learning batches: what each holds and which one a running turn serves. A leaf (reads rows only), so the
// file door and the technique tools ask the same question.

import { getDb } from '../db/connection.js';
import { getOwnerName, isTrainerAgent } from '../config/platform.js';
import { turnContext } from '../agent/turn-context.js';

/** One thing a batch asks the Trainer to learn from: a task that finished well again and again, or a lesson. */
export interface LearningItem { kind: 'practice' | 'lesson'; taskId: string | null; text: string }

/** What the batch under that thread held; empty when no list of it was kept. */
export function learningItems(threadId: string): LearningItem[] {
  const items = getDb().prepare('SELECT items FROM technique_learning_batches WHERE thread_id = ?').pluck().get(threadId) as string | undefined;
  return items ? JSON.parse(items) as LearningItem[] : [];
}

/** The batch the Trainer's running turn serves, by its thread: the engine's own message, or a turn that works on the
 *  task the batch opened. Every other turn serves none, work another agent gives on that thread included. */
export function learningBatchOf(agentId: string): string | null {
  const turn = isTrainerAgent(agentId) ? turnContext(agentId) : undefined;
  if (!turn) return null;
  return getDb().prepare(`SELECT thread_id FROM technique_learning_batches WHERE thread_id IN (
      SELECT a2a_thread_id FROM messages WHERE id = ? AND source_agent_id = 'system'
      UNION SELECT a2a_thread_id FROM work WHERE id IN (?, ?) AND requester_id = 'system')`)
    .pluck().get(turn.triggerMessageId ?? null, turn.servedWork?.taskId ?? null, turn.servedJob) as string | undefined ?? null;
}

const MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const DAY = /(?<!\d)(?:(?:19|20)\d\d([-/.]?)[01]\d\1[0-3]\d|\d{1,2}([-/.])\d{1,2}\2(?:\d\d){1,2})(?!\d)/g;
/** Who a mail came from: the words before the address. */
const SENDER = /([\p{L}'\u2019.-]+ [\p{L}'\u2019-]+)"? <(?=[^\s<>@]+@)/gu;
/** A house number and the two words after it; group 1 is the words. */
const STREET = /(?<![\p{L}\d.,:/#-])\d{1,5}[a-z]? ([\p{L}'\u2019-]{3,} [\p{L}'\u2019-]{2,})/giu;

/** What a draft repeats of the records its batch showed: `values` are their mail addresses and their numbers as long as a
 *  phone's or an account's (its last four digits too), `names` the people of their mails and of the contacts, and streets. */
export function valuesOfTheWork(threadId: string, draft: string): { values: string[]; names: string[] } {
  const db = getDb();
  const work = (db.prepare("SELECT content FROM messages WHERE a2a_thread_id = ? AND source_agent_id = 'system'").pluck().all(threadId) as string[]).join('\n');
  const digits = (text: string): string => text.replace(/\D/g, '');
  const numbers = (text: string, more: number): string[] => text.replace(DAY, '\n').match(new RegExp(String.raw`\d(?:[ ./()-]{0,2}\d){${more},}`, 'g')) ?? [];
  const known = numbers(work, 5).map(digits), mails = new Set<string>(work.toLowerCase().match(MAIL));
  const values = [...(draft.match(MAIL) ?? []).filter((m) => mails.has(m.toLowerCase())),
    ...numbers(draft, 3).filter((n) => known.some((k) => k.endsWith(digits(n)) || digits(n).includes(k)))];
  const words = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const shown = words(work), said = words(draft);
  const people = [...[...work.matchAll(SENDER)].map((m) => m[1]), ...(db.prepare("SELECT display_name FROM contacts WHERE display_name LIKE '% %'").pluck().all() as string[]).filter((n) => shown.includes(words(n)))];
  // A job that needs an address writes it more than once; a count ("1 total differs") stands once.
  const streets = [...work.matchAll(STREET)].filter(([whole]) => shown.split(words(whole).trimEnd()).length > 2);
  // A part of a name or street counts when the records write it nowhere else: "2 open orders" is no street where "open orders" stands too.
  const rest = words([...people, ...streets.map((m) => m[0])].reduce((text, whole) => text.replaceAll(whole, ' | '), work.replace(MAIL, ' ')));
  const alone = (part: string): boolean => said.includes(words(part)) && !rest.includes(words(part));
  const names = [...people.filter((n) => said.includes(words(n)) || alone(n.split(' ').at(-1)!)), ...streets.map((m) => m[1]).filter(alone)];
  return { values: [...new Set(values)], names: [...new Set(names)] };
}

/** What a learned technique says of itself wherever its steps reach an agent; empty for every other technique. */
export const learnedNote = (learnedFrom: string | null): string => (learnedFrom
  ? ` The Dojo learned this technique from past work. It yields to ${getOwnerName()}'s words, standing rules (USER.md and the vault) and own techniques: where they differ, those come first.` : '');

/** The engine's "drafts only", for a turn that serves a learning batch. */
export function nightlyDraftsOnlyRefusal(agentId: string, verb: string): string | null {
  if (!learningBatchOf(agentId)) return null;
  return `Refused: ${verb} is not allowed on the nightly learning batch. Save new drafts only (save_technique with publish: false); the owner decides what is published or changed.`;
}
