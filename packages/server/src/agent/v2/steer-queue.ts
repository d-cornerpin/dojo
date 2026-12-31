// Ordered steers, declared precedence: floors firing in one beat all deliver, highest first. An entry
// leaves when confirmed in the assembled array or out of attempts; each floor latches once per turn per key.

import { withAuthorHead } from './steer-author-head.js';
/** Every floor that may steer the model. One id per floor, never two floors sharing one. */
export type SteerFloorId =
  | 'ungrounded-claim' | 'delivery-denial' | 'failed-save-claim' | 'uncommitted-promise'
  | 'false-delivery-claim' | 'unsourced-quote' | 'one-more-look' | 'handed-back-ask'
  | 'surface-changed' | 'forced-reply' | 'delegation-exit'
  | 'start-ack' | 'words-not-sent' | 'owed-interrupt' | 'promise-floor'
  | 'a2a-missed-reply' | 'going-idle-in-progress'
  | 'output-grind' | 'empty-response' | 'dead-end' | 'add-notes-stop'
  | 'hoarding-advisory'
  | 'redundant-closeout' | 'near-duplicate-reply' | 'long-text-reply' | 'inline-choices';

export interface SteerFloorSpec {
  readonly id: SteerFloorId;
  /** Lower delivers first. Ties break on enqueue order (FIFO within a priority). */
  readonly priority: number;
  /** A check of the finished reply, which buys an agent call: a `fact` the record contradicts may take either of the turn's
   *  two places, a `first` only the first; `apart` is outside the two, one of them in a turn. */
  readonly hold?: 'fact' | 'first' | 'apart';
  readonly why: string;
}

/** Bands: 10s truth guards, 20s silence floors (a human is waiting), 40s loop health, 60s continuity,
 *  70s bookkeeping, 90s advice (never blocks). */
export const STEER_PRECEDENCE: readonly SteerFloorSpec[] = [
  { id: 'ungrounded-claim',      priority: 10, hold: 'fact', why: 'reply claims a send, and a send of this turn did not land' },
  { id: 'delivery-denial',       priority: 11, hold: 'fact', why: 'reply denies a send the receipt ledger recorded' },
  { id: 'failed-save-claim',     priority: 12, hold: 'fact', why: 'reply may claim a save or a file write that failed this turn' },
  { id: 'uncommitted-promise',   priority: 13, hold: 'fact', why: 'reply says the promise is recorded and the work ledger holds nothing' },
  // Reads this turn's tool results: dojo_report writes no deliveries row, so guard 10 cannot see it.
  { id: 'false-delivery-claim',  priority: 14, hold: 'fact', why: 'reply says the artifact was delivered and the only tool that could send it ERRORED this turn' },
  { id: 'unsourced-quote',       priority: 15, hold: 'fact', why: 'reply quotes words that nothing read this turn contains' },
  { id: 'one-more-look',         priority: 16, hold: 'first', why: 'reply gives up on what the person asked, or claims all of something this turn read only in part' },

  { id: 'forced-reply',          priority: 20, hold: 'apart', why: 'the turn is ending with nothing said to the person waiting; the reply is required' },
  { id: 'surface-changed',       priority: 21, hold: 'fact', why: 'a page or an app took back a value this turn set and read back' },
  { id: 'delegation-exit',       priority: 23, why: 'work handed off, the turn about to end silently' },
  // Before the start-ack: a turn shown the request's answer only after it replied would have that reply refused.
  { id: 'handed-back-ask',       priority: 24, why: 'a person waits on a request whose helpers answered, or a dead run handed back: what came back and what was done come before acting' },

  { id: 'start-ack',             priority: 25, why: 'the user has been waiting with no word this turn' },
  { id: 'words-not-sent',        priority: 26, why: 'words written beside a tool call stayed a note the person never got' },
  { id: 'owed-interrupt',        priority: 27, why: 'a mid-turn human message may go unanswered' },
  { id: 'promise-floor',         priority: 28, hold: 'fact', why: 'the reply promised work the turn never did' },

  { id: 'a2a-missed-reply',      priority: 30, why: 'a peer asked and got prose instead of a reply' },
  { id: 'going-idle-in-progress', priority: 31, why: 'silent stop with in_progress work dangling' },

  // Above empty-response: a call that burned its whole output budget must not be diagnosed as an empty one.
  { id: 'output-grind',          priority: 39, why: 'the model spent its whole output budget reasoning, with no tool call and no answer' },
  { id: 'empty-response',        priority: 40, why: 'the model returned nothing, twice' },
  { id: 'dead-end',              priority: 43, why: 'consecutive passes whose every call came back empty or refused' },
  // Priority 60 (compaction-recap, retired) is never reused.
  { id: 'add-notes-stop',        priority: 61, why: 'went quiet after a note with the task still open' },

  // These four hold the reply and state the fact; written again, the reply goes out.
  { id: 'redundant-closeout',    priority: 73, hold: 'apart', why: 'a short final line after this turn already delivered its answer' },
  { id: 'near-duplicate-reply',  priority: 74, hold: 'first', why: 'a final reply matching one already sent' },
  { id: 'long-text-reply',       priority: 75, hold: 'first', why: 'a reply to a text message longer than one long text' },
  { id: 'inline-choices',        priority: 76, hold: 'first', why: 'a reply asks the person to choose with the options run together in one sentence' },
  { id: 'hoarding-advisory',     priority: 90, why: 'advice only: it never blocks and says so' },
];

const BY_ID = new Map<SteerFloorId, SteerFloorSpec>(STEER_PRECEDENCE.map((f) => [f.id, f]));

/** The table is the one authority on steer order; other orderings sort by this, never keep a copy. */
export function steerPriority(floor: SteerFloorId): number {
  return BY_ID.get(floor)!.priority;
}

/** Unconfirmed pushes before an entry is abandoned, so one un-injectable steer cannot block the queue. */
export const MAX_STEER_DELIVERY_ATTEMPTS = 3;

export interface SteerEntry {
  readonly floor: SteerFloorId;
  readonly content: string;
  /** Latch key. `''` for a plain one-shot floor; the assign id / tool signature for a keyed one. */
  readonly key: string;
  /** The other floors whose facts this one steer tells. */
  readonly also?: readonly SteerFloorId[];
  readonly priority: number;
  /** Monotonic per turn: the FIFO tiebreak within a priority. */
  readonly seq: number;
  /** `state.loopCount` at enqueue. The start-ack reminder's gate reads it off the entry. */
  readonly atLoop: number;
  readonly attempts: number;
  readonly shown?: readonly SteerShown[];
}

/** A request and put-back event a steer hands a turn, recorded as shown once the steer is delivered. */
export interface SteerShown { readonly askId: string; readonly putBackId: number }

export interface SteerQueue {
  /** Waiting to be delivered, unordered here; `nextSteer` applies the table. */
  readonly pending: readonly SteerEntry[];
  /** THE LATCH. Every accepted enqueue, for the whole turn, delivered or not. */
  readonly fired: readonly SteerEntry[];
  readonly seq: number;
}

export function emptySteerQueue(): SteerQueue {
  return { pending: [], fired: [], seq: 0 };
}

/** Has this floor already produced a steer this turn (with no `key`, under any)? A steer still WAITING counts. */
export function steerFired(q: SteerQueue, floor: SteerFloorId, key?: string): boolean {
  return q.fired.some((e) => (e.floor === floor && (key === undefined || e.key === key)) || !!e.also?.includes(floor));
}

const holdOf = (floor: SteerFloorId): SteerFloorSpec['hold'] => BY_ID.get(floor)!.hold;
/** The turn's places taken by checks of its finished reply. */
const holds = (q: SteerQueue): number => q.fired.filter((e) => ['fact', 'first'].includes(holdOf(e.floor) ?? '')).length;

/** May the decision model examine the turn's next reply? Not once two were sent back, by whichever check: it examined
 *  both. A required reply follows silence, which it never examines. */
export const mayExamine = (q: SteerQueue): boolean => q.fired.filter((e) => holdOf(e.floor) && e.floor !== 'forced-reply').length < 2;

/** May this check of the finished reply buy one more agent call? Never for what it already told this turn, and a second
 *  look is not asked of a turn already told of its dead end. */
export function mayHold(q: SteerQueue, floor: SteerFloorId, key?: string): boolean {
  if (steerFired(q, floor, key) || (floor === 'one-more-look' && steerFired(q, 'dead-end'))) return false;
  // Asked whether a line said it all, an agent may only say that line again: that repeat is still held.
  if (holdOf(floor) === 'apart') return !q.fired.some((e) => holdOf(e.floor) === 'apart' && e.key !== 'asked');
  return holds(q) < (holdOf(floor) === 'fact' ? 2 : 1);
}

export function steerFiredAtLoop(q: SteerQueue, floor: SteerFloorId): number | null {
  const hit = q.fired.find((e) => e.floor === floor);
  return hit ? hit.atLoop : null;
}

export interface SteerRequest {
  readonly floor: SteerFloorId;
  readonly content: string;
  readonly key?: string;
  readonly also?: readonly SteerFloorId[];
  readonly atLoop: number;
  readonly shown?: readonly SteerShown[];
}

/** Enqueue a steer unless this floor (same key) already fired this turn; pending peers survive. */
export function enqueueSteer(q: SteerQueue, req: SteerRequest): SteerQueue {
  const key = req.key ?? '';
  if (steerFired(q, req.floor, key)) return q;
  const spec = BY_ID.get(req.floor);
  if (!spec) return q; // unreachable: the id union is the table's own keys
  const entry: SteerEntry = {
    floor: req.floor, content: withAuthorHead(req.content), key, also: req.also,
    priority: spec.priority, seq: q.seq + 1, atLoop: req.atLoop, attempts: 0, shown: req.shown,
  };
  return {
    ...q,
    pending: [...q.pending, entry],
    fired: [...q.fired, entry],
    seq: q.seq + 1,
  };
}

export function nextSteer(q: SteerQueue): SteerEntry | null {
  if (q.pending.length === 0) return null;
  return [...q.pending].sort((a, b) => (a.priority - b.priority) || (a.seq - b.seq))[0];
}

/** Confirmed in the array the provider was handed: it leaves `pending`. */
export function markSteerDelivered(q: SteerQueue, entry: SteerEntry): SteerQueue {
  if (!q.pending.some((e) => e.seq === entry.seq)) return q;
  return { ...q, pending: q.pending.filter((e) => e.seq !== entry.seq) };
}

/** Pushed but not confirmed: count the attempt, and at the limit drop it from `pending`. */
export function markSteerAttempted(q: SteerQueue, entry: SteerEntry): SteerQueue {
  const attempts = entry.attempts + 1;
  if (attempts >= MAX_STEER_DELIVERY_ATTEMPTS) return { ...q, pending: q.pending.filter((e) => e.seq !== entry.seq) };
  return { ...q, pending: q.pending.map((e) => (e.seq === entry.seq ? { ...e, attempts } : e)) };
}

/** Abandon a giving-up ladder's own pending entries only: an earlier truth guard must not burn with them.
 *  The family is required so a rung can never widen its reach by leaving it off. */
export function clearSteerQueueFor(q: SteerQueue, floors: readonly SteerFloorId[]): SteerQueue {
  const mine = q.pending.filter((e) => floors.includes(e.floor));
  if (mine.length === 0) return q;
  return { ...q, pending: q.pending.filter((e) => !floors.includes(e.floor)) };
}
