// THE DECISION: how board work handed in, or closed by the owner, becomes Done, Closed (couldn't be done),
// Sent back or Cancelled. Project ends are `project-state.ts`; service housekeeping is `housekeeping.ts`.
//   - approve / send_back decide a waiting hand-in, by `whoDecides` (never the worker) or the owner. An agent
//     approves only after opening every proof item (`open-proof.ts`); the reason is one line.
//   - owner_done / cancel are the owner's, from the dashboard, from any open state; the main agent may cancel on his words.
//   - a run of a live schedule (scope `run`) is decided on its own: approve or send back returns it to Open.
// The owner may also decide by words an agent relays from the message it answers (`deciderOf`).
// One unit per row (`applyDecision`): adjudication, `decided` event, transition (`claim: 'decided'`), effects.
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { getPMAgentId, isPrimaryAgent } from '../../config/platform.js';
import { ownerAskedInThisTurn, projectCloseRefusal } from '../row-authority.js';
import { recordDecisionReceipt, deliveryIdOf } from '../../agent/v2/deliveries.js';
import { transition, appendWorkEvent, isTerminal, askIdForMessage, jobOfPieceSql, ownerHoldStands, type Actor, type WorkOutcome, type WorkState } from '../store.js';
import { taskScope, projectScope, heldByOwnerSql, ENGINE_SCAFFOLD_ROOT_KIND } from '../tracker-view.js';
import { tellUnfinishedTasks, tellHolder } from './project-state.js';
import { ownerAskedToLift } from './hold.js';
import { latestHandIn, workerOf, workersOf, unitOrRollback, recordAdjudication, OWNER_ID, ENGINE_ID } from './record.js';
import { assignTaskOnThread } from './hand-in.js';
import { openedEveryItem } from './open-proof.js';
import { proofDelivery, engineProof } from './proof.js';
import { inFlightOccurrence, owedRunDelivery } from '../occurrences.js';
import { occurrenceRunStatus } from '../occurrence-runs.js';
import { recordOwnerRemainder } from '../measure-close-gate.js';
import { whoDecides, decidedBy, requestOf } from './who-decides.js';
import { onDecided, wakeReview } from './effects.js';
import { endStallCard } from '../../healer/owner-notices.js';
import { resultForEndedRequest } from '../../agent/v2/counterparty.js';
import { cardOfSql } from '../ask-settlement.js';
import { standing } from '../../agent/v2/work-lineage.js';
import { onPieceEnded, onRequestAnswered } from '../task-ended.js';
import { judgment } from '../../agent/decision-hooks.js';
import type { Question } from '../../agent/decide.js';

const logger = createLogger('work-decide');

// What the owner's quoted words may be asked to do. Who wrote them and when is proven elsewhere; these ask what they say.
const QUESTIONS = {
  approves: {
    type: 'noul', instructions: 'Does `message` say yes to the work named in `asked_about`: accept it, approve it or call it good?',
    criteria: { true: '"Yes", "Looks good", "Approved", "Go ahead", "That works, thanks"', false: '"No", "Not yet", a complaint, a change wanted, or words about something else' },
  },
  lifts_hold: {
    type: 'noul', instructions: 'Does `message` ask for the hold on the work named in `asked_about` to end, or agree that the work goes on?',
    criteria: { true: '"Release the hold", "Can you release the hold?", "Pick it up again", "Go ahead", "Yes, carry on"', false: '"Thanks, looks good", "Not yet", "Keep waiting", a question that asks for nothing, or words about something else' },
  },
  changes_hold: {
    type: 'noul', instructions: 'Does `message` ask for the work named in `asked_about` to stay on hold, or for its hold to get a new time or reason?',
    criteria: { true: '"Hold it until Monday", "Keep that on hold", "Wait for the vendor first", "Can you hold it until next week?"', false: '"Thanks, looks good", "Release the hold", "Go ahead", a question that asks for nothing, or words about something else' },
  },
  calls_off: {
    type: 'noul', instructions: 'Does `message` call off the work named in `asked_about`: cancel it, drop it or say it is no longer wanted?',
    criteria: { true: '"Cancel that", "Can you cancel that?", "Never mind", "Drop it", "Yes, scrap it"', false: '"Thanks, looks good", "Not yet", "Keep going", a change wanted, a question that asks for nothing, or words about something else' },
  },
} satisfies Record<string, Question>;
type Means = keyof typeof QUESTIONS;
const UNPROVEN: Record<Means, { read: string; so: string; instead: string }> = {
  approves: { read: 'a clear yes', so: 'nothing is approved and the card stays', instead: 'tap the card, or answer it with a plain yes' },
  lifts_hold: { read: 'asking for the hold to end', so: 'the hold stays', instead: 'lift it on the dashboard, or ask for that plainly' },
  changes_hold: { read: 'asking for the hold to stay or change', so: 'the hold stays as it is', instead: 'change it on the dashboard, or ask for that plainly' },
  calls_off: { read: 'calling the work off', so: 'nothing is cancelled', instead: 'cancel it on the dashboard, or ask for that plainly' },
};

/** Why the owner's quoted words do not do what the call would do with them, or null. Anything but a clear yes refuses. */
export async function quoteRefusal(agentId: string, quote: string, means: Means, title: string): Promise<string | null> {
  const said = await judgment(`owner_words/${means}`, {
    agentId, state: { message: quote, asked_about: title }, questions: { [means]: QUESTIONS[means] },
  });
  if (said?.[means] === true) return null;
  const { read, so, instead } = UNPROVEN[means];
  return said === null
    ? `"${quote}" could not be checked just now, so ${so}. The owner can ${instead.split(',')[0]}. Nothing changed.`
    : `"${quote}" could not be read as ${read}, so ${so}. The owner can ${instead}. Nothing changed.`;
}

const titleOf = (workId: string): string =>
  (getDb().prepare('SELECT title FROM work WHERE id = ?').get(workId) as { title: string | null } | undefined)?.title ?? '';

/** `quoteRefusal` for a quote that would change or lift the owner's hold on this row (`status`: the one asked for, absent
 *  for a retask); null leaves every other answer to the door. */
export async function ownerHoldRefusal(agentId: string, workId: string, quote: unknown, status?: string | null): Promise<string | null> {
  if (!ownerHoldStands(workId, false) || !ownerAskedToLift(agentId, quote)) return null;
  return quoteRefusal(agentId, String(quote), status === 'paused' || status === 'blocked' ? 'changes_hold' : 'lifts_hold', titleOf(workId));
}

export type Verdict = 'approve' | 'send_back' | 'cancel' | 'owner_done';
export interface DecideInput {
  workId: string;
  /** The deciding agent, or null for the owner on the dashboard. */
  deciderAgentId: string | null;
  verdict: Verdict;
  reason: string;
  /** The owner's own words, when an agent relays his decision. */
  ownerQuote?: string;
  /** The engine's ground: absent, a run it counted at 0; `delivered`, a delivered message. */
  engineBasis?: 'delivered';
}
/** `unclosed`: a project's open tasks that did not close with it. */
export type DecideResult = { kind: 'decided'; to: WorkState; text: string; unclosed: string[] } | { kind: 'refused'; text: string };

const VERDICTS: readonly Verdict[] = ['approve', 'send_back', 'cancel', 'owner_done'];
export const refused = (text: string): DecideResult => ({ kind: 'refused', text: `Refused: ${text}` });

/** Each handed-in row's ask: when he was first asked about it since it was handed in, and only where his card stood
 *  after it, so a record raised before the hand-in, or with no card behind it, asks nothing about this one. */
function openOwnerCards(): Map<string, number> {
  const rows = getDb().prepare(
    `SELECT w.id AS id, MIN(e.created_at) AS first
       FROM work w JOIN work_events e ON e.work_id = w.id
      WHERE w.state = 'handed_in' AND e.kind = 'validation_escalated' AND COALESCE(json_extract(e.payload, '$.card'), 1) = 1
        AND e.id > (SELECT MAX(h.id) FROM work_events h WHERE h.work_id = w.id AND h.kind = 'handed_in')
      GROUP BY w.id`,
  ).all() as Array<{ id: string; first: number }>;
  return new Map(rows.map((r) => [r.id, r.first]));
}

type Who = { owner: true } | { owner: false; agentId: string };

/** Who is deciding: the owner on the dashboard, or by his words relayed by an agent (a cancel by the main agent; an
 *  approve or send back, by an agent that did not work the row, of the one hand-in he was asked about, from a message
 *  written after he was asked, an approval only as his whole message), or else the agent itself. */
function deciderOf(input: DecideInput): Who | { refused: string } {
  if (input.deciderAgentId === null) return { owner: true };
  const relayer = input.deciderAgentId;
  if (input.ownerQuote === undefined || input.ownerQuote.trim() === '') return { owner: false, agentId: relayer };
  const no = (why: string): { refused: string } => ({ refused: `${why} Nothing changed.` });
  let after: number | undefined;
  if (input.verdict === 'cancel') {
    if (!isPrimaryAgent(relayer)) return no('only the main agent cancels a task on the owner\'s words.');
  } else if (input.verdict === 'approve' || input.verdict === 'send_back') {
    if (workersOf(input.workId).has(relayer)) return no('you worked this, so you cannot pass on the owner\'s decision of it; the owner taps the card.');
    const cards = openOwnerCards();
    after = cards.get(input.workId);
    if (after === undefined) return no('the owner\'s relayed words decide only a hand-in the owner was asked about.');
    if (cards.size > 1) return no('two questions to the owner are open, so a yes cannot be matched; the owner taps the card.');
  } else {
    return no('only the owner closes work directly, on the dashboard.');
  }
  const proof = ownerAskedInThisTurn(relayer, input.ownerQuote, { whole: input.verdict === 'approve', after });
  return proof.ok ? { owner: true } : no(`the owner's words could not be verified: ${proof.why}.`);
}

/** The task's measure was last set by its creator, and at its opening when the creator also works it. */
function measureSetByCreator(workId: string): boolean {
  const r = getDb().prepare(
    `SELECT w.requester_id AS creator, json_extract(e.payload, '$.set_by') AS setBy, json_extract(e.payload, '$.at_open') AS atOpen
       FROM work w JOIN work_events e ON e.work_id = w.id AND e.kind = 'measured' AND json_extract(e.payload, '$.set_by') IS NOT NULL
      WHERE w.id = ? ORDER BY e.id DESC LIMIT 1`,
  ).get(workId) as { creator: string | null; setBy: string; atOpen: number | null } | undefined;
  return !!r && r.setBy === r.creator && (r.creator !== workerOf(workId) || r.atOpen === 1);
}

/** Why this agent may not decide this hand-in, or null. The engine decides only the approval of a finished
 *  run the Dojo recorded complete: one whose measure, set by the task's creator, it counted at 0 itself, or one that delivered what it owes. */
function agentRefusal(agentId: string, workId: string, name: string, verdict: Verdict, basis?: 'delivered'): string | null {
  if (agentId === ENGINE_ID) {
    const h = latestHandIn(workId);
    const run = inFlightOccurrence(workId, { anyState: true });
    const ok = verdict === 'approve' && !!h?.scope && h.outcome === 'finished'
      && !!run && occurrenceRunStatus(run.id) === 'complete' && (basis === 'delivered'
      ? owedRunDelivery(run.id) !== null
      : engineProof(workId).some((i) => i.kind === 'measure') && measureSetByCreator(workId));
    return ok ? null : `${name} is not a run the engine decides.`;
  }
  if (workersOf(workId).has(agentId)) return `${name} is your own work; no agent decides work it worked or handed in.`;
  const decider = whoDecides(workId);
  if (decider?.kind !== 'agent' || decider.agentId !== agentId) {
    return `${name} is not yours to decide; it is decided by ${decider?.kind === 'agent' ? decider.agentId : 'the owner'}.`;
  }
  const opened = verdict === 'approve' ? openedEveryItem(agentId, workId) : { ok: true as const };
  return opened.ok ? null
    : `open the proof before approving: work_validate(action="open_proof", task_id="${workId}", item=N) for item${opened.unopened.length === 1 ? '' : 's'} ${opened.unopened.join(', ')}.`;
}

/** Where a done row settles: the newest delivery the hand-in carries, else the newest on record, else a
 *  decision receipt. Called inside the decision's unit, so a refused decision leaves no receipt. */
function settleOn(workId: string, decider: string): string | null {
  const items = latestHandIn(workId)?.items ?? [];
  const delivered = items.filter((i) => i.kind === 'delivery').pop()?.ref ?? proofDelivery(workId);
  return delivered ?? deliveryIdOf(recordDecisionReceipt(workId, decider === OWNER_ID ? 'The owner' : `Agent ${decider}`, 'a decision on its hand-in'));
}

interface Applied { verdict: Verdict; reason: string; deciderId: string; by: Actor; outcome: 'finished' | 'cant_be_done'; run: boolean; relay?: { relayedBy: string; quote: string }; delivery?: string }

/** One row moved by a decision, as one unit, then the decision's effects. */
function applyDecision(id: string, from: WorkState, to: WorkState, p: Applied): WorkOutcome {
  let decisionId = 0;
  const moved = unitOrRollback(() => {
    const resultDeliveryId = to === 'done' ? p.delivery ?? settleOn(id, p.deciderId) : null;
    const rejected = p.verdict === 'send_back';
    recordAdjudication(id, rejected || p.run ? (p.outcome === 'finished' ? 'done' : 'failed') : to, p.deciderId, resultDeliveryId, p.reason, rejected ? 'rejected' : 'upheld');
    decisionId = appendWorkEvent(id, 'decided', p.deciderId, { verdict: p.verdict, reason: p.reason, to, ...p.relay });
    return transition(id, {
      to, by: p.by, actorId: p.deciderId, reason: `${p.verdict}: ${p.reason}`, expectedState: from,
      claim: to === 'sent_back' ? undefined : 'decided', resultDeliveryId,
      evidenceRef: p.by === 'engine' ? p.delivery ?? inFlightOccurrence(id, { anyState: true })?.id : undefined,
    });
  });
  if (moved.kind === 'applied') { onDecided(id, decisionId); endStallCard(id); }
  return moved;
}

/** A job ended without a hand-in: it is no longer its worker's to do, or nothing is left to do. */
export function endJob(t: { id: string; state: WorkState }, reason: string, byOwner: boolean): void {
  applyDecision(t.id, t.state, 'abandoned', { verdict: 'cancel', reason, deciderId: byOwner ? OWNER_ID : ENGINE_ID, by: byOwner ? 'owner' : 'agent', outcome: 'cant_be_done', run: false });
}

/** The job a worker holds on a thread ends when it handed that work on; `to` names who has it now. */
export function endHandedOnJob(threadId: string, workerId: string, to: string): void {
  const job = assignTaskOnThread(threadId, workerId);
  if (job) endJob(job, `handed on to ${to}, who does the work now`, false);
}

/** A helper's piece called off ends the job on it in the same unit (`transition`'s cascade): the piece's end is the
 *  ground, recorded as the owner's when that end was his, else the engine's. */
function endJobsOfPiece(pieceId: string, byOwner: boolean): void {
  const jobs = getDb().prepare(`SELECT t.id, t.state FROM work p JOIN work t ON ${jobOfPieceSql('t', 'p')} AND t.opened_at <= p.closed_at
      AND t.state NOT IN ('done', 'failed', 'abandoned') WHERE p.id = ?`).all(pieceId) as Array<{ id: string; state: WorkState }>;
  for (const t of jobs) endJob(t, 'the job it was for was called off', byOwner);
}
onPieceEnded(endJobsOfPiece);

/** A request's end ends its cards: called off, every open card (any holder) is cancelled by its decider; answered, the
 *  engine's own cards close done on its delivery. */
export function endCardsOf(askId: string, to: 'done' | 'abandoned', deciderAgentId: string | null, reason: string): void {
  if (to === 'abandoned') {
    const cards = getDb().prepare(`SELECT c.id FROM work a JOIN work c ON ${cardOfSql('c', 'a')} AND c.state NOT IN ('done', 'failed', 'abandoned') WHERE a.id = ?`)
      .all(askId) as Array<{ id: string }>;
    for (const c of cards) decide({ workId: c.id, deciderAgentId, verdict: 'cancel', reason });
    return;
  }
  // From the agent's open tasks (`ix_work_queue`); never a scheduled card or one the owner holds.
  const cards = getDb().prepare(`SELECT t.id, t.state, a.result_delivery_id AS delivery FROM work a JOIN work t ON t.agent_id = a.agent_id
      AND t.kind = 'task' AND t.state IN ('open', 'claimed', 'blocked', 'sent_back', 'handed_in') AND t.source_message_id = a.root_id
      AND t.schedule_json IS NULL AND t.next_run_at IS NULL AND NOT ${heldByOwnerSql('t')} AND t.root_kind = '${ENGINE_SCAFFOLD_ROOT_KIND}'
    WHERE a.id = ? AND a.state = 'done'`).all(askId) as Array<{ id: string; state: WorkState; delivery: string }>;
  for (const t of cards) applyDecision(t.id, t.state, 'done', { verdict: 'approve', reason, deciderId: ENGINE_ID, by: 'engine', outcome: 'finished', run: false, delivery: t.delivery });
}
// The request's end also ends the hold on a hand-in made for it (`questionsHoldUntil`): its review starts now.
onRequestAnswered((askId) => {
  endCardsOf(askId, 'done', null, 'the request it was opened for was answered');
  try {
    const held = decidedBy(getPMAgentId()).find((id) => askIdForMessage(requestOf(id)?.root ?? '') === askId);
    if (held) wakeReview(held, 'request closed');
  } catch (err) {   // a wake that cannot be had leaves the ladder's; it never undoes the answer
    logger.warn('a held hand-in was not woken at its request\'s answer; the ladder will reach it', { askId, error: String(err) });
  }
});

/** THE DECISION (header). */
export function decide(input: DecideInput): DecideResult {
  if (!VERDICTS.includes(input.verdict)) return refused(`"${String(input.verdict)}" is not a verdict. Use approve or send_back.`);
  const row = getDb().prepare(
    `SELECT id, kind, title, state, agent_id AS worker, a2a_thread_id AS thread, source_message_id AS request FROM work w WHERE w.id = ? AND ((${taskScope('w')}) OR (${projectScope('w')}))`,
  ).get(input.workId) as { id: string; kind: string; title: string | null; state: WorkState; worker: string; thread: string | null; request: string | null } | undefined;
  if (!row) return refused(`there is no task or project ${input.workId} on the board.`);
  const name = `"${row.title ?? row.id}" [${row.id}]`;
  const reason = input.reason.trim();
  if (reason === '' || /[\r\n]/.test(reason)) return refused('a decision states its reason in one line.');
  const who = deciderOf(input);
  if ('refused' in who) return refused(who.refused);

  if (input.verdict === 'cancel' || input.verdict === 'owner_done') {
    const ended = input.verdict === 'cancel' && (row.thread ? resultForEndedRequest(row.worker, row.thread)   // its piece was called off
      : ['called_off', 'ended', 'left'].includes(standing(askIdForMessage(row.request ?? '')) ?? ''));
    if (!who.owner && !ended) return refused(`only the owner cancels or closes ${name} directly. Nothing changed.`);
    if (isTerminal(row.state)) return refused(`${name} is already closed (${row.state}).`);
    const held = row.kind === 'project' && input.deciderAgentId !== null ? projectCloseRefusal(input.deciderAgentId, row.id) : null;
    if (held) return refused(held);
  } else {
    if (row.state !== 'handed_in') return refused(`${name} is ${row.state}, not handed in; there is nothing to decide.`);
    const no = who.owner ? null : agentRefusal(who.agentId, row.id, name, input.verdict, input.engineBasis);
    if (no) return refused(no);
  }

  const deciderId = who.owner ? OWNER_ID : who.agentId;
  const by: Actor = who.owner ? 'owner' : deciderId === ENGINE_ID ? 'engine' : deciderId === getPMAgentId() ? 'pm' : 'agent';
  const last = row.state === 'handed_in' ? latestHandIn(row.id) : null;
  const outcome = last?.outcome ?? 'finished';
  const run = last?.scope === 'run' && (input.verdict === 'approve' || input.verdict === 'send_back');
  const to: WorkState = run ? 'open' : input.verdict === 'send_back' ? 'sent_back' : input.verdict === 'cancel' ? 'abandoned'
    : input.verdict === 'owner_done' || outcome === 'finished' ? 'done' : 'failed';
  const relay = who.owner && input.deciderAgentId !== null ? { relayedBy: input.deciderAgentId, quote: input.ownerQuote ?? '' } : undefined;
  const p = { verdict: input.verdict, reason, deciderId, by, outcome, run, relay };
  const moved = applyDecision(row.id, row.state, to, p);
  if (moved.kind !== 'applied') return refused(`${name} could not move to ${to}: ${moved.detail}.`);
  if (input.verdict === 'owner_done') recordOwnerRemainder(row.id);
  const unclosed: string[] = [];
  if (isTerminal(to)) {
    const open = getDb().prepare(
      `SELECT w.id, w.state FROM work w WHERE w.parent_id = ? AND ${taskScope('w')} AND w.state NOT IN ('done','failed','abandoned')`,
    ).all(row.id) as Array<{ id: string; state: WorkState }>;
    for (const t of open) {   // a task has no proof of its own here, so it never ends done with its project
      const child = applyDecision(t.id, t.state, 'abandoned', { ...p, reason: `closed with its project: ${reason}`, outcome: 'cant_be_done', run: false });
      if (child.kind !== 'applied') unclosed.push(t.id);
      else tellHolder(t.id, row.id, reason, input.deciderAgentId);
    }
    if (input.verdict !== 'cancel' && input.verdict !== 'owner_done') tellUnfinishedTasks(row.id);   // his own close is not news to him
  }
  const words: Partial<Record<WorkState, string>> = { done: 'Done', failed: "Closed: couldn't be done", sent_back: 'Sent back to its worker', abandoned: 'Cancelled', open: 'decided for this run; the schedule goes on' };
  const left = unclosed.length > 0 ? ` Not closed with it: ${unclosed.join(', ')}.` : '';
  return { kind: 'decided', to, unclosed, text: `Decided: ${name} is ${words[to]}. Reason: ${reason}${left}` };
}

/** `decide` as an agent calls it. An approval or a cancel passed on in the owner's words gets one more question, whether
 *  they say so: `deciderOf` only knows who wrote them and when. `apply` is the write the answer lets through. */
export async function decideRelayed(input: DecideInput, apply: () => DecideResult = () => decide(input)): Promise<DecideResult> {
  const means: Means | null = input.verdict === 'approve' ? 'approves' : input.verdict === 'cancel' ? 'calls_off' : null;
  if (means && input.deciderAgentId !== null && input.ownerQuote?.trim()) {
    const who = deciderOf(input);
    if ('refused' in who) return refused(who.refused);
    const no = await quoteRefusal(input.deciderAgentId, input.ownerQuote, means, titleOf(input.workId));
    if (no) return refused(no);
  }
  return apply();
}
