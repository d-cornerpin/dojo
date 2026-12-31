// A TASK OF THE OWNER: what an agent waits on him for, and the only record of it. A `work` row with `root_kind` 'owner',
// outside the board (`taskScope`): who asked (`agent_id`), the question (`description` in the agent's own words,
// `title` in plain ones), the task it holds (`parent_id`, none when it stands alone) and the message it was asked with
// (`root_id`, empty until the asking turn ends).
import { randomUUID } from 'node:crypto';
import { plainWords } from '@dojo/shared';
import type { DeliveryInput } from '../agent/v2/deliveries.js';
import type { Question } from '../agent/decide.js';
import { judgment } from '../agent/decision-hooks.js';
import { onTheModel } from '../agent/decision-policy.js';
import { abortInFlight, onArrivalWhileBusy } from '../agent/shared-state.js';
import { personsWaiting } from '../agent/v2/owed.js';
import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { getOwnerName, isPrimaryAgent } from '../config/platform.js';
import { redactHandedCredentials } from '../credentials/secret-values.js';
import { turnContext, turnStamp } from '../agent/turn-context.js';
import { REPLY_HOLD_REASON } from '../agent/v2/answered-edge.js';
import { channelOfConversation } from '../memory/conversations.js';
import { bubble, normalizeQuote, ownerWords, PERSON_INBOUND, ROW_COLS } from '../tracker/owner-words.js';
import { abandonedBySql, appendWorkEvent, OWNER_TASK, ownerHoldStands, transition } from './store.js';
import { appendAuditEntry, AUDIT_KIND } from './audit-trail.js';
import { clearHold, holdOf, setHold } from './done/hold.js';
import { OWNER_ID } from './done/record.js';
import { tasksServedBy } from './task-turns.js';
import { taskScope } from './tracker-view.js';
import { workingExpr } from './terminal-states.js';

export const isOwnerRef = (ref: unknown): boolean => typeof ref === 'string'
  && ['user', 'the user', 'owner', 'the owner', getOwnerName().toLowerCase()].includes(ref.trim().toLowerCase());
/** Any other door that is given the owner as the assignee. */
export const ASK_HIM = 'Error: the owner is asked when the work gets there, one question at a time: work_open(kind="task", assigned_to="user", title="<the question, word for word>"). Nothing was assigned.';

/** A call that opens a question to the owner: it asks him, and puts nothing the agent promised on the board. */
export const asksOwner = (c: { name?: string | null; arguments?: Record<string, unknown> }): boolean => c.name === 'work_open' && isOwnerRef(c.arguments?.assigned_to);

/** Whom a turn's work is for beside the owner: a contact's conversation or another agent's thread; null for the owner himself or the agent's own.
 *  A helper's result, and the question whether the owner should know, are for the person they came from. */
function workFor(agentId: string, turn: number | null): string | null {
  const root = getDb().prepare(`SELECT t.root_kind AS kind, t.root_id AS id,
      (SELECT e.turn_number FROM messages e WHERE e.id = t.root_id AND e.origin_intent = 'owner_should_know') AS about,
      (SELECT substr(p.parent_id, 5) FROM work p WHERE p.root_kind = 'a2a_thread' AND p.root_id = t.root_id AND p.agent_id = t.agent_id AND p.parent_id LIKE 'ask:%' ORDER BY p.opened_at DESC LIMIT 1) AS handedOn
    FROM turns t WHERE t.agent_id = ? AND t.turn_number = ?`).get(agentId, turn) as { kind: string | null; id: string; about: number | null; handedOn: string | null } | undefined;
  if (root?.about != null) return workFor(agentId, root.about);
  const ask = root?.kind === 'ask' ? root.id : root?.handedOn;
  if (!ask) return root?.kind === 'a2a' ? root.id : null;
  const m = getDb().prepare(`SELECT ${ROW_COLS}, conversation_id AS conversation FROM messages WHERE id = ?`)
    .get(ask) as (Parameters<typeof ownerWords>[0] & { conversation: string | null }) | undefined;
  return m && ownerWords(m, 0) === null ? m.conversation ?? ask : null;
}

const WAITS = 'Waiting for the owner:';
/** Opens the question and holds its task. `hand`: it asks for his hand in the browser or on the Mac (`browser/handoff.ts`).
 *  The same words asked again take the place of the question before, but a question never that of a request for his hand,
 *  which `stands`, nor the Mac's that of the browser's. Asked for two tasks or for two people, they are two. */
export function openOwnerTask(p: { agentId: string; question: string; taskId: string | null; hand?: 'browser' | 'mac'; messageId?: string }): { id: string; stands: boolean } {
  const { agentId } = p;
  const words = redactHandedCredentials(agentId, p.question).trim(), title = plainWords(words).trim();
  return withUnit(() => {
    const db = getDb(), at = Date.now();
    const { turnNumber } = turnStamp(agentId);
    const open = db.prepare(`SELECT id, title, intent, parent_id AS task, origin_turn AS turn FROM work WHERE root_kind = '${OWNER_TASK}' AND state = 'open' AND agent_id = ?`)
      .all(agentId) as Array<{ id: string; title: string; intent: string; task: string | null; turn: number | null }>;
    const before = open.find((q) => !(p.hand === 'mac' && q.intent === 'browser') && normalizeQuote(q.title) === normalizeQuote(title)
      && (p.taskId && q.task ? q.task === p.taskId : workFor(agentId, q.turn) === workFor(agentId, turnNumber)));
    const taskId = p.taskId ?? before?.task ?? null;
    const stands = !p.hand && !!before && before.intent !== 'question';
    const id = stands ? before.id : `owner:${randomUUID()}`;
    if (stands) db.prepare('UPDATE work SET parent_id = ? WHERE id = ?').run(taskId, id);
    else {
      db.prepare(`INSERT INTO work (id, kind, parent_id, agent_id, assignee_agent, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, description, origin_turn, opened_at, updated_at)
        VALUES (?, 'task', ?, ?, ?, 'agent', '${OWNER_TASK}', ?, 'open', ?, 0, 0, ?, ?, ?, ?, ?)`)
        .run(id, taskId, agentId, OWNER_ID, p.messageId ?? '', p.hand ?? 'question', title, words, turnNumber, at, at);
      appendWorkEvent(id, 'opened', agentId, { parent_id: taskId });
      if (before) endOwnerTask(before.id, 'agent', agentId, 'asked again');
    }
    // The agent's word on whom the task waits takes the place of the engine's bare reply hold, of no other.
    if (taskId && (holdOf(taskId)?.reason ?? REPLY_HOLD_REASON) === REPLY_HOLD_REASON) setHold(taskId, 'paused', `${WAITS} ${title}`, 'engine');
    return { id, stands };
  });
}

/** Ends the question, and with the last one the pause it brought to its task. */
export function endOwnerTask(id: string, by: 'agent' | 'owner', actorId: string, reason: string): void {
  withUnit(() => {
    const q = getDb().prepare('SELECT parent_id AS task FROM work WHERE id = ?').get(id) as { task: string | null } | undefined;
    if (transition(id, { to: 'abandoned', by, actorId, reason }).kind !== 'applied' || !q?.task) return;
    const more = getDb().prepare(`SELECT 1 FROM work WHERE parent_id = ? AND root_kind = '${OWNER_TASK}' AND state = 'open'`).get(q.task);
    if (!more && holdOf(q.task)?.reason.startsWith(WAITS)) clearHold(q.task, actorId);   // a pause set for anything else stays
  });
}

/** Whether something brings the agent back to a promise of this turn: a time it has, or an open question the turn asked the owner. */
export const comesBack = (promiseId: string, agentId: string, turn: number): boolean => !!getDb().prepare(`SELECT 1 FROM work
  WHERE (id = ? AND next_attempt_at IS NOT NULL) OR (agent_id = ? AND origin_turn = ? AND root_kind = '${OWNER_TASK}' AND state = 'open')`).get(promiseId, agentId, turn);

export function endOwnerTasksOf(agentId: string, reason: string): void {
  for (const id of getDb().prepare(`SELECT id FROM work WHERE agent_id = ? AND root_kind = '${OWNER_TASK}' AND state = 'open'`).pluck().all(agentId) as string[]) endOwnerTask(id, 'agent', agentId, reason);
}

export interface OwnerTask {
  id: string; agentId: string; turn: number | null; question: string; taskId: string | null; hand: 'browser' | 'mac' | null;
  messageId: string; seq: number; conversationId: string | null; thread: string | null; channel: string; at: number; endedAt: number | null; byHim: number;
}
/** The questions that reached him, newest first: the open ones, or all that were asked with one message. */
const askedTasks = (messageId?: string): OwnerTask[] => getDb().prepare(`SELECT w.id, w.agent_id AS agentId, w.origin_turn AS turn, w.title AS question, w.parent_id AS taskId, NULLIF(w.intent, 'question') AS hand,
    m.id AS messageId, m.seq, m.conversation_id AS conversationId, c.thread_root AS thread, COALESCE(c.channel, 'dashboard') AS channel, m.sent_at AS at,
    w.closed_at AS endedAt, ${abandonedBySql('w', 'owner')} AS byHim
  FROM work w JOIN messages m ON m.id = w.root_id LEFT JOIN conversations c ON c.id = m.conversation_id
  WHERE w.root_kind = '${OWNER_TASK}' AND ${messageId ? 'm.id = ?' : "w.state = 'open'"} AND ${bubble('m')} ORDER BY m.seq DESC, w.rowid`).all(...(messageId ? [messageId] : [])) as OwnerTask[];

const HERE = ['dashboard', 'voice'], JUDGED = 'answer_judged', ANSWERS = 'owner_words/answers';
type HisMessage = Parameters<typeof ownerWords>[0] & { id: string; at: number; served: number | null; words: string; repliesTo: string | null; answers?: boolean };
/** His messages after the question and before its end, newest first: in its thread, or anywhere on its channel when it
 *  stands in none, or as a reply to it; one he took back unread is none. `answers`: what was judged of it for this question. */
function hisMessages(q: OwnerTask): HisMessage[] {
  if (q.hand === 'browser') return [];   // the browser waits for Return alone
  const places = q.thread ? [] : HERE.includes(q.channel) ? HERE : [q.channel];
  const judged = new Map((getDb().prepare(`SELECT json_extract(payload, '$.evidence_json') AS id, json_extract(payload, '$.to_status') = 'yes' AS yes FROM work_events
    WHERE work_id = ? AND kind = '${AUDIT_KIND}' AND json_extract(payload, '$.entry_kind') = '${JUDGED}'`).all(q.id) as Array<{ id: string; yes: number }>).map((e) => [e.id, e.yes === 1]));
  const rows = getDb().prepare(`SELECT id, sent_at AS at, served_by_turn AS served, CASE WHEN inbound_meta LIKE '%"replyTo"%' THEN json_extract(inbound_meta, '$.replyTo.id') END AS repliesTo, ${ROW_COLS}
    FROM messages WHERE agent_id = ? AND created_at >= ? AND sent_at > ? AND sent_at <= ? AND ${PERSON_INBOUND}
    AND NOT (served_by_turn IS NULL AND EXISTS (SELECT 1 FROM work a WHERE a.id = 'ask:' || messages.id AND ${abandonedBySql('a', 'owner')}))
    AND (conversation_id IS ? OR channel IN (SELECT value FROM json_each(?)) OR repliesTo = ?) ORDER BY seq DESC`)
    .all(q.agentId, q.at - 1000, q.at, q.endedAt ?? Number.MAX_SAFE_INTEGER, q.conversationId, JSON.stringify(places), q.messageId) as HisMessage[];
  return rows.flatMap((r) => { const words = ownerWords(r, 0); return words === null ? [] : [{ ...r, words, answers: judged.get(r.id) }]; });
}

/** His answer to the question: a reply to it, else his first message there judged to answer it. Where nothing judges, with
 *  no decision model or once the question ended other than by Done, his first message there not judged otherwise is it. */
function answerTo(q: OwnerTask): HisMessage | undefined {
  const his = hisMessages(q).reverse();
  return his.find((r) => r.repliesTo === q.messageId || r.answers)
    ?? ((q.endedAt !== null && !q.byHim) || !onTheModel(ANSWERS) ? his.find((r) => r.answers === undefined) : undefined);
}

/** His latest messages judged for one question, and the most requests at one turn's end. */
const LATEST = 5;
/** Longer words are cut: a question whose answer stood behind the cut keeps waiting. */
const MOST_CHARS = 4_000;
const REACTS: Question = { type: 'noul', instructions: 'In `conversation`, does the person react to `question`, so that the assistant need not ask it again?',
  criteria: { true: 'Yes: a part of them replies to it, even in one word or beside a new request: a choice, a guess, "you decide", "I do not know, ask someone else", or that it is no longer needed or already done.', false: 'No: they speak only of something else, reply to a later question of the assistant, only greet or thank, or put the answer off.' } };
/** Do his words answer the question? Shown with what he read last, and with the question before it when that was not it. */
function reacts(q: OwnerTask, before: string, words: string): ReturnType<typeof judgment> {
  const readLast = normalizeQuote(plainWords(before)).includes(normalizeQuote(q.question));
  const conversation = [...(readLast ? [`Assistant: ${before}`] : [`Assistant (earlier): ${q.question}`, `Assistant (just now): ${before}`]), `Person: ${words.slice(0, MOST_CHARS)}`];
  return judgment(readLast ? ANSWERS : `${ANSWERS}_earlier`, { agentId: q.agentId, state: { conversation, question: q.question }, questions: { reacts: REACTS } });
}

/** Judges his messages the agent has read against each question still waiting there, one request for each, once the reply is
 *  out. It gives way to a person who waits and stops at the first request that gets no answer; what is left unjudged keeps
 *  its question waiting and is taken up at the next turn's end. An unsure verdict is a no. */
async function judgeHisWords(agentId: string): Promise<void> {
  const named = getDb().prepare(`SELECT 1 FROM work WHERE root_kind = '${OWNER_TASK}' AND root_id = ?`);
  const unjudged = waitsOnOwner().filter((q) => q.agentId === agentId).flatMap((q) => hisMessages(q).slice(0, LATEST)
    .filter((m) => m.served !== null && m.answers === undefined && !(m.repliesTo && named.get(m.repliesTo))).map((said) => ({ q, said })));   // a reply to another question answers that one
  if (unjudged.length === 0) return;
  const { previousAgentMessage } = await import('../agent/v2/classifiers/inbound-routing.js');
  const personWaits = (): boolean => personsWaiting(agentId) !== 0;
  const off = onArrivalWhileBusy(agentId, () => { if (personWaits()) abortInFlight(agentId, 'a person waits', { scope: 'turn' }); });
  try {
    for (const { q, said } of unjudged.slice(0, LATEST)) {
      if (personWaits()) return;
      const v = await reacts(q, previousAgentMessage(agentId, said.id) ?? q.question, said.words);
      if (!v) return;
      appendAuditEntry(q.id, 'engine', { entryKind: JUDGED, toStatus: v.reacts ? 'yes' : 'no', evidenceJson: said.id });
    }
  } finally { off(); }
}

/** THE ONE ANSWER to "what waits on the owner": asked, not ended, and not answered. */
export const waitsOnOwner = (): OwnerTask[] => askedTasks().filter((q) => !answerTo(q));

/** When he answered what was asked with a message, and when he pressed Done on it. */
export const answeredAt = (messageId: string): number | null => askedTasks(messageId).map((q) => answerTo(q)?.at).find(Boolean) ?? null;
export const doneAt = (messageId: string): number | undefined => askedTasks(messageId).find((q) => q.byHim)?.endedAt ?? undefined;

/** The question an agent's paused task waits on, when it reached him. */
export const questionOf = (taskId: string): OwnerTask | undefined => askedTasks().find((q) => q.taskId === taskId);

function servedTask(agentId: string) {
  const task = tasksServedBy(agentId).map((id) => getDb().prepare(`SELECT w.id, w.title, w.repeat_interval AS repeats FROM work w WHERE w.id = ? AND ${taskScope('w')} AND ${workingExpr('w', true)}`)
    .get(id) as { id: string; title: string; repeats: number | null } | undefined).find(Boolean);
  return task && task.repeats === null ? task : null;   // a routine's run goes on: its question stands alone
}

/** What a task call says when the agent names its own question to the owner, by id or by its words; null for anything else. */
export function ownerQuestionLine(agentId: string, typed: string): string | null {
  const q = getDb().prepare(`SELECT id, state FROM work WHERE agent_id = ? AND root_kind = '${OWNER_TASK}' AND ? IN (id, substr(id, 7), title) ORDER BY opened_at DESC LIMIT 1`)
    .get(agentId, typed) as { id: string; state: string } | undefined;
  if (!q) return null;
  const stands = q.state !== 'open' ? 'It has ended: nothing is left to close.'
    : askedTasks().some((o) => o.id === q.id && hisMessages(o).length > 0) ? 'The owner has written since: if that answers it, it ends by itself when your turn ends, and nothing is left to close.'
      : 'It still waits for the owner, who ends it: there is nothing for you to close.';
  return `is a question you asked the owner, not a task, so no task call takes it. ${stands}`;
}

/** What the agent is told of the task its question holds; '' when it holds none. */
export function heldLine(agentId: string): string {
  const held = servedTask(agentId);
  return held ? `\n"${held.title}" waits for it. Once you have the answer: work_update(action="status", task_id="${held.id.slice(0, 8)}", status="in_progress").` : '';
}

/** The raise already has its own message. Bind this question to it before publishing the card. */
export function linkOwnerQuestion(agentId: string, question: string, messageId: string): void {
  openOwnerTask({ agentId, question, messageId, taskId: servedTask(agentId)?.id ?? null });
}

/** `work_open(kind="task", assigned_to="user")`. An agent whose words do not reach the owner is sent to its own asker. */
export function assignToOwner(agentId: string, args: Record<string, unknown>): string {
  const question = typeof args.title === 'string' ? args.title.trim() : '';
  if (!question) return 'Error: title is required: the question for the owner, word for word.';
  if (args.scheduled_start || args.repeat_unit) return 'Error: something to tell the owner at a set time is a reminder: work_open(kind="reminder", what, when). Nothing was opened.';
  const turn = turnContext(agentId);
  if (!isPrimaryAgent(agentId) && !turn?.address?.isOwner && turn?.root?.kind !== 'occurrence') {
    return 'Refused: your words on this work do not reach the owner. Ask the agent that gave it to you, with send_to_agent; it can ask the owner.';
  }
  if (openOwnerTask({ agentId, question, taskId: servedTask(agentId)?.id ?? null }).stands) {
    return '[OK] This stands in their Activity already, as your request for their hand; nothing new was opened. You are called when they return it: end your turn.';
  }
  return `[OK] The owner's task: "${question}". It stands in their Activity until it is answered. If your words this turn do not ask it yet, ask it now, then go on or end your turn.${heldLine(agentId)}`;
}

/** The promises with no time of their own that these questions were asked for, and that are still owed: those of the
 *  request a question was asked for or, when none stands there, the newest one to the same contact within a day of it.
 *  None once the owner called the request off or stopped a turn from `since`, the one that read his answer. `due`: no
 *  other question of that turn waits, and no turn from `since` sent something to the person it is owed to. */
function promisesWaitingOn(asked: OwnerTask[], since: number | null): Array<{ id: string; words: string; request: string | null; turn: number; due: number }> {
  const madeIn = (turns: string, p: string): string => `EXISTS (SELECT 1 FROM turns t LEFT JOIN messages e ON e.id = t.root_id WHERE t.agent_id = w.agent_id
        AND t.turn_number IN (${turns}) AND (${p}.root_id IN (t.root_id, 'turn:' || t.turn_number) OR ${p}.id = e.task_id))`;
  const open = "work n WHERE n.agent_id = w.agent_id AND n.kind = 'commitment' AND n.state = 'open'";
  return getDb().prepare(`SELECT c.id, c.title AS words, CASE WHEN c.root_id NOT LIKE 'turn:%' THEN c.root_id END AS request, MAX(w.origin_turn) AS turn,
      NOT EXISTS (SELECT 1 FROM work o WHERE o.root_kind = '${OWNER_TASK}' AND o.state = 'open' AND o.agent_id = w.agent_id AND o.origin_turn = w.origin_turn)
      AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.agent_id = c.agent_id AND d.turn_number >= @since AND d.conversation_id = c.conversation_id AND d.outcome IN ('delivered', 'pending')) AS due
    FROM json_each(@asked) q JOIN work w ON w.id = q.key
    JOIN work c ON c.agent_id = w.agent_id AND c.kind = 'commitment' AND c.state = 'open' AND c.next_attempt_at IS NULL
      AND (${madeIn('w.origin_turn, (SELECT m.turn_number FROM messages m WHERE m.id = w.root_id)', 'c')} OR (NOT EXISTS (SELECT 1 FROM ${open} AND ${madeIn('w.origin_turn', 'n')})
        AND c.id = (SELECT n.id FROM ${open} AND n.conversation_id = q.value AND ABS(n.opened_at - (SELECT unixepoch(t.started_at) * 1000 FROM turns t
          WHERE t.agent_id = w.agent_id AND t.turn_number = w.origin_turn)) < 86400000 ORDER BY n.opened_at DESC, n.rowid DESC LIMIT 1)))
    WHERE NOT EXISTS (SELECT 1 FROM work a WHERE a.id = 'ask:' || c.root_id AND ${abandonedBySql('a', 'owner')})
      AND NOT EXISTS (SELECT 1 FROM turns s WHERE s.agent_id = c.agent_id AND s.turn_number >= @since AND s.exit_reason = 'stop')
    GROUP BY c.id`)
    .all({ asked: JSON.stringify(Object.fromEntries(asked.map((q) => [q.id, workFor(q.agentId, q.turn)]))), since }) as Array<{ id: string; words: string; request: string | null; turn: number; due: number }>;
}

/** What the agent asked him in the turn that read his answer follows that question up: it goes on for the request of
 *  `turn`, so the wake waits for its end. False when nothing was asked. */
const followedUp = (agentId: string, read: number | null, turn: number): boolean => getDb().prepare(`UPDATE work SET origin_turn = ?
  WHERE agent_id = ? AND origin_turn = ? AND root_kind = '${OWNER_TASK}' AND state = 'open' AND parent_id IS NULL`).run(turn, agentId, read).changes > 0;

/** A question as the wake names it, with what he said to it when he answered by a message; a cut answer says so. */
function withAnswer(q: OwnerTask): string {
  const said = redactHandedCredentials(q.agentId, answerTo(q)?.words ?? '');
  return said ? `"${q.question}" (the owner's answer: "${said.length > MOST_CHARS ? `${said.slice(0, MOST_CHARS)}…` : said}")` : `"${q.question}"`;
}

/** Ends these questions and, in the same unit, writes the agent's wake for what waited on them: a task it can go on with,
 *  or each promise it still owes, unless it asked on: then the last question's end brings it. */
async function endAndGoOn(find: () => OwnerTask[], by: 'agent' | 'owner', reason: string, how: string): Promise<boolean> {
  const { redriveWithoutReply } = await import('../agent/agent-notice.js');
  return withUnit(() => {
    const asked = find(), read = by === 'agent' ? Math.max(...asked.map((q) => answerTo(q)!.served!)) : null;
    for (const q of asked) endOwnerTask(q.id, by, by === 'owner' ? OWNER_ID : q.agentId, reason);
    for (const taskId of new Set(asked.map((q) => q.taskId))) {
      if (taskId && ownerHoldStands(taskId, false)) continue;
      const these = asked.filter((q) => q.taskId === taskId), toAgentId = these[0].agentId;
      const wake = (id: string, next: string, request?: string | null): void => void redriveWithoutReply({ toAgentId, fromAgentId: null, taskId: id, request,
        content: `[Engine hint: the owner ${how} ${these.map(withAnswer).join(' and ')}. ${next} If you still lack the answer, ask for it unless you just did; never guess it. [${id}]]` });
      if (taskId) wake(taskId, 'Go on with the task.');
      const owed = taskId ? [] : promisesWaitingOn(these, read), later = owed.length > 0 && followedUp(toAgentId, read, owed[0].turn);
      for (const p of owed) if (p.due && !(later && p.turn === owed[0].turn)) wake(p.id, `Your promise is still open: "${p.words}". If you have not kept it yet, keep it now and give the person the outcome that concerns them, in your own words. The owner's answer to you is not by itself permission to pass on anything else the owner said. If you are unsure what the owner meant for that person, ask the owner first. Once the promise is kept, close it with work_close_request(action="commitment").`, p.request);
    }
    return asked.length > 0;
  });
}

/** He pressed Done on the message: its questions end, and the agent goes on with what they held. */
export const doneByOwner = (messageId: string): Promise<boolean> => endAndGoOn(() => waitsOnOwner().filter((q) => q.messageId === messageId && !q.hand),
  'owner', 'the owner pressed Done', 'pressed Done on what you asked, so they have dealt with it:');

/** The end of an agent's turn: each new question is tied to the message that brought it to him, and one standing alone, or
 *  that asked for his hand on the Mac, ends once the turn that took his answer is over. True when the agent had a question open. */
export async function settleOwnerTasks(agentId: string): Promise<boolean> {
  const db = getDb();
  const open = db.prepare(`SELECT id, description AS words, root_id AS asked, origin_turn AS turn FROM work WHERE agent_id = ? AND root_kind = '${OWNER_TASK}' AND state = 'open'`)
    .all(agentId) as Array<{ id: string; words: string; asked: string; turn: number | null }>;
  for (const q of open) if (!q.asked) db.prepare('UPDATE work SET root_id = ? WHERE id = ?').run(await broughtBy(agentId, q.turn, q.words), q.id);
  if (onTheModel(ANSWERS)) await judgeHisWords(agentId);
  const answered = () => askedTasks().filter((q) => q.agentId === agentId && (answerTo(q)?.served ?? null) !== null);
  const { endMacRequest, macRequests } = await import('../agent/browser/handoff.js');
  const lent = new Set(answered().filter((q) => q.taskId && q.hand === 'mac').map((q) => q.id));
  for (const r of macRequests()) if (lent.has(r.id)) endMacRequest(r, 'over');   // as Return does, so that a routine goes on as its run
  await endAndGoOn(() => answered().filter((q) => !q.taskId),
    'agent', 'the owner answered it', 'answered what you asked:');
  return open.length > 0;
}

/** The message that brought the question to him: of the turn's words that reached him those that hold it, or all of them
 *  when it was asked in other words; of these the newest sent elsewhere, else the newest. Words sent by a tool have no
 *  message yet and get one in the conversation they went to: their row names the one the turn serves. A question that
 *  reached him nowhere is posted on his dashboard, as `raise` does. */
async function broughtBy(agentId: string, turn: number | null, question: string): Promise<string> {
  const { sendReachedOwner } = await import('../services/owner-now.js');
  const toHim = sendReachedOwner(), db = getDb();
  const sent = (db.prepare(`SELECT d.tool, d.channel, d.recipient_id AS recipient, d.conversation_id AS conversationId, unixepoch(d.created_at) * 1000 + 999 AS at, m.id AS messageId,
      COALESCE(m.content, CASE WHEN json_valid(d.payload_json) THEN json_extract(d.payload_json, '$.text') END, '') AS words
    FROM deliveries d LEFT JOIN turns t ON t.agent_id = d.agent_id AND t.turn_number = d.turn_number
    LEFT JOIN messages m ON m.id = CASE WHEN d.tool = 'auto-route' THEN t.answer_message_id ELSE d.message_id END
    WHERE d.agent_id = ? AND d.turn_number = ? AND d.outcome IN ('delivered', 'pending') AND d.channel <> 'voice' AND d.tool <> 'engine-ack'
      AND (m.id IS NOT NULL OR d.channel <> 'dashboard') AND (m.id IS NULL OR (${bubble('m')})) ORDER BY d.rowid DESC`)
    .all(agentId, turn) as Array<{ tool: string; channel: DeliveryInput['channel']; recipient: string | null; conversationId: string | null; at: number; messageId: string | null; words: string }>)
    .filter((d) => toHim(d.channel, d.recipient));
  const holds = sent.filter((d) => normalizeQuote(plainWords(d.words)).includes(normalizeQuote(plainWords(question))));
  const from = holds.length ? holds : sent, by = from.find((d) => d.channel !== 'dashboard') ?? from[0];
  if (by?.messageId) return by.messageId;
  if (!by) return (await import('../services/raise/raises.js')).postOnDashboard(agentId, question);
  const { deliveredResult, insertMessage } = await import('../memory/message-store.js');
  const { conversationFor } = await import('../agent/v2/deliveries.js');
  const where = conversationFor({ agentId, tool: '', channel: by.channel, recipientId: by.recipient, outcome: 'delivered',
    conversationId: channelOfConversation(by.conversationId) === by.channel ? by.conversationId : null });
  const said = /mail_send$|outlook_send$/.test(by.tool) ? by.words.replace(/^.*\n/, '') : by.words;   // a new mail's words begin with its subject
  const { id } = insertMessage({ agentId, role: 'assistant', content: said || question, ...deliveredResult(where, null) });
  db.prepare('UPDATE messages SET created_at = ?, sent_at = ? WHERE id = ?').run(by.at, by.at, id);   // the second it was sent: he may have answered since
  return id;
}
