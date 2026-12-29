// A person's message is work when it asks for a job of several steps and, as a reply, is not only a decline; a decline left
// unanswered, or a step answer between the lines, is neither; no answer falls to the word list. A helper's note: finished work?

import type { Question } from '../../decide.js';
import { judgment, type Ask } from '../../decision-hooks.js';
import { ownWords } from '../counterparty.js';
import { getDb } from '../../../db/connection.js';
import { NON_ANSWERING_DISPLAY_KINDS } from '../../../work/ask-settlement.js';
import type { TurnRoot } from '../../turn-context.js';
import { START_ACK_ORIGIN_INTENT } from '../../../memory/origin-intents.js';
import { withSessionBoundary } from '../../../memory/session-boundary.js';

const SEVERAL_STEPS: Question = { type: 'noul', instructions: "Does `message` ask the assistant to do a job that takes several steps, such as researching, comparing, planning, organizing, or producing something over time? If `previous_agent_message` is given, `message` is the person's reply to it.",
  criteria: { true: 'Yes: the person hands over a job of several steps, even in a few words.', false: 'No: chat, news, thanks, a correction, never mind, one question, or one quick action.' } };
/** Asked beside SEVERAL_STEPS when a previous message is attached: a yes here makes a work verdict not work. */
const DECLINED: Question = { type: 'noul', instructions: 'Does `message` ask nothing of the assistant? Answer yes only if it just thanks, acknowledges, or turns down an offer in `previous_agent_message`. Turning down an offer is not saying no to work: a no to something the assistant did, chose or is doing wants it changed. A message that wants work stopped, cancelled, undone, changed, replaced or redone, even in one word, is not a yes. Answer no as well if it names what to use instead; if it adds something; if it asks a question; or if it says yes. If in doubt, answer no.',
  criteria: { true: 'Yes: it only thanks, acknowledges or turns down an offer, such as "ok thanks", "got it", "great", "no thanks", "maybe later", "no, leave it", "never mind, found it".', false: 'No: it wants something done or changed, such as "stop", "call it off", "fire that helper and use a new one", "no, the blue one", "begin again, make it longer", "yes go ahead", "when is it?", or a new request.' } };
const DELIVERABLE: Question = { type: 'noul', instructions: 'Does `message` announce that a finished piece of work (a document, post, link, file or result) is ready for someone to receive?' };

/** The tail of the agent's last reply in this conversation and session before the message (not the engine's start line), so
 *  "yes, do it" reads as the reply it is. At most 1,500 characters, starting at a line or a sentence. */
const PREVIOUS_CHARS = 1_500;
export function previousAgentMessage(agentId: string, messageId: string | undefined): string | null {
  try {
    const session = withSessionBoundary(agentId);
    const text = (getDb().prepare(
      `SELECT content FROM messages WHERE agent_id = ? AND conversation_id = (SELECT conversation_id FROM messages WHERE id = ?) AND role = 'assistant'
         AND display_kind NOT IN (${NON_ANSWERING_DISPLAY_KINDS.map(() => '?').join(', ')}) AND COALESCE(origin_intent, '') <> ?${session.sql}
         AND rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY rowid DESC LIMIT 1`,
    ).get(agentId, messageId, ...NON_ANSWERING_DISPLAY_KINDS, START_ACK_ORIGIN_INTENT, ...session.params, messageId) as { content: string } | undefined)?.content;
    if (text === undefined || text.length <= PREVIOUS_CHARS) return text ?? null;
    const tail = text.slice(-PREVIOUS_CHARS);
    const start = /[\n.!?]\s+(?=\S)/.exec(tail);
    return start ? tail.slice(start.index + start[0].length) : tail;
  } catch { return null; }
}

// With no answer from the model: two action verbs joined by a conjunction or a new sentence, or three anywhere, is work.
const ACTION_VERBS = new Set([
  'pull', 'fetch', 'get', 'grab', 'download', 'retrieve', 'send', 'email', 'message', 'text', 'imessage', 'post', 'publish',
  'create', 'make', 'build', 'generate', 'draft', 'write', 'compose', 'summarize', 'summarise', 'compile', 'aggregate', 'gather',
  'find', 'search', 'look', 'lookup', 'investigate', 'check', 'research', 'compare', 'contrast', 'weigh',
  'update', 'edit', 'change', 'modify', 'fix', 'patch', 'delete', 'remove', 'clear', 'archive',
  'schedule', 'plan', 'organize', 'organise', 'analyze', 'analyse', 'review', 'audit', 'evaluate', 'remind', 'notify', 'alert',
  'export', 'import', 'backup', 'restore', 'attach', 'upload', 'save', 'split', 'divide', 'distribute', 'combine',
]);
const CONJUNCTIONS = new Set(['and', 'then', 'also', 'plus', 'after', 'next']);
/** A word after one of these is a noun ("any new emails"), not an action. */
const NOUN_AFTER = new Set([
  'any', 'the', 'a', 'an', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'some', 'this', 'that', 'these', 'those',
  'few', 'several', 'many', 'all', 'no', 'every', 'each', 'another', 'such', 'new', 'old', 'recent', 'latest', 'pending', 'unread',
]);
const VERB_ENDINGS: ReadonlyArray<[RegExp, string]> = [[/s$/, ''], [/ed$/, ''], [/ed$/, 'e'], [/ing$/, ''], [/ing$/, 'e']];
const isVerb = (word: string): boolean => ACTION_VERBS.has(word) || VERB_ENDINGS.some(([end, stem]) => end.test(word) && ACTION_VERBS.has(word.replace(end, stem)));
export function wordListSaysWork(message: string): boolean {
  const lower = message.toLowerCase();
  const words = lower.replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean);
  const verbs = words.filter((w, i) => isVerb(w) && !NOUN_AFTER.has(words[i - 1] ?? '')).length;
  const joins = words.filter((w) => CONJUNCTIONS.has(w)).length + (lower.match(/[.!?;\n]+\s+(?=[a-z0-9])/g) ?? []).length;
  return verbs >= 3 || (verbs >= 2 && joins >= 1);
}

/** Each turn is judged on the words it reads, once, however many times it is assembled and whichever reader asks first. */
const judged = new WeakMap<object, { message: string; said: Promise<{ work: boolean | undefined; declined: boolean }> }>();

export function inboundIsWork(turnCtx: { root?: TurnRoot | null; readingBegan?: boolean }, agentId: string, message: string): Promise<boolean | undefined> {
  const last = judged.get(turnCtx);
  let said = turnCtx.readingBegan || last?.message === message ? last?.said : undefined;
  if (!said) {
    const previous = message.trim() ? previousAgentMessage(agentId, turnCtx.root?.id) : null;
    const ask: Ask = previous === null
      ? { agentId, state: { message }, questions: { needs_several_steps: SEVERAL_STEPS } }
      : { agentId, state: { message, previous_agent_message: previous }, questions: { needs_several_steps: SEVERAL_STEPS, declined: DECLINED } };
    said = message.trim()
      ? judgment('inbound_routing', ask).then((v) => ({
        work: v === null ? (wordListSaysWork(message) || undefined) : v.needs_several_steps && (previous === null || v.declined !== undefined ? !v.declined : undefined),
        declined: v?.declined === true,
      }))
      : Promise.resolve({ work: undefined, declined: false });
    judged.set(turnCtx, { message, said });
  }
  return said.then((v) => v.work);
}

/** The turn's message only declined or acknowledged the agent's last one, so it asks for nothing; unjudged reads no. */
export const inboundAsksNothing = async (turnCtx: object): Promise<boolean> => (await judged.get(turnCtx)?.said)?.declined ?? false;

const ANSWERS: Question = { type: 'noul', instructions: 'Does `reply` answer or deal with `request`? Saying it will be done, or why not, counts. A `request` that asks for nothing by itself (a greeting, thanks, a remark, only a part of another message) is a yes. If in doubt, answer yes.',
  criteria: { true: 'Yes: the reply answers it, does it, declines it or speaks to it, alone or together with other things, or `request` asks for nothing by itself.', false: 'No: `request` asks for something and the reply leaves it out.' } };
/** The open requests a reply leaves out, asked of every one but the one the turn serves (a job turn serves none of
 *  them). Only a clear no leaves a request open; no verdict, or no words to ask about, closes it. */
export async function askedAndNotAnswered<T extends { workId: string; rowid: number }>(agentId: string, turnNumber: number, served: string | null, asks: T[]): Promise<Set<string>> {
  const extra = asks.filter((a) => a.workId !== served);
  if (extra.length === 0) return new Set();
  const db = getDb();
  const reply = (db.prepare(`SELECT content FROM messages WHERE agent_id = ? AND turn_number = ? AND role = 'assistant' AND display_kind = 'agent-text' ORDER BY rowid`)
    .all(agentId, turnNumber) as Array<{ content: string }>).map((r) => r.content).join('\n\n');
  const left = new Set<string>();
  for (const a of reply ? extra : []) {
    const request = (db.prepare('SELECT content FROM messages WHERE rowid = ?').get(a.rowid) as { content: string }).content;
    const words = ownWords(request).trim();
    if (words && (await judgment('ask_coverage', { agentId, state: { request: words, reply }, questions: { answered: ANSWERS } }))?.answered === false) left.add(a.workId);
  }
  return left;
}

export const deliverableJudged = async (agentId: string, payload: string, rule: boolean): Promise<boolean> =>
  (await judgment('inbound_routing/deliverable', { agentId, state: { message: payload }, questions: { asked: DELIVERABLE } }))?.asked ?? rule;
