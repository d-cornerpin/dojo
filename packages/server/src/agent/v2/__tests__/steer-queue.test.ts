// PHASE-4 T3 — the ordered steer queue.
//
// ── THE DEFECT THIS FILE OPENED WITH, AND ITS RED ───────────────────────────────────────
// The first clause below was written against the mechanism that existed (`state.pendingNudge`,
// one string) and run before anything was built. Its red, verbatim:
//
//   × THE ONE-SLOT LOSS > two guards firing in one beat BOTH deliver
//     AssertionError: expected [ Array(1) ] to deeply equal [ …(2) ]
//     - "[System: your reply says you already delivered something to Barista…]"
//       "[Engine receipt: you DID send iMessage to Barista 2 minutes ago…]"
//
// Both guards were composed, both were persisted, both were logged as sent, and the first
// one no longer existed. That is the loss, driven rather than argued.
//
// The clause is unchanged in what it ASSERTS. What changed is the mechanism underneath it.

import { describe, it, expect, afterEach } from 'vitest';
import type { WsEvent } from '@dojo/shared';
import { persistEngineSteer } from '../engine-steer.js';
import { initState, type AgentTurnState } from '../state.js';
import {
  clearSteerQueueFor, emptySteerQueue, enqueueSteer, markSteerAttempted, markSteerDelivered,
  nextSteer, steerFired, steerFiredAtLoop,
  MAX_STEER_DELIVERY_ATTEMPTS, STEER_PRECEDENCE,
  type SteerQueue,
} from '../steer-queue.js';


/** t196 (A4): the queue tags a bare steer as an engine line on the way in; these fixtures are bare. */
const sys = (text: string): string => `[System: ${text}]`;
function freshState(): AgentTurnState {
  return initState({
    agentId: 'steer-queue-test',
    contextWindow: 200000,
    isAutoRouted: false,
    configuredModelId: 'claude-sonnet-4-6',
    turnNumber: 3,
    triggeredByIMessage: false,
    triggeredByA2AReplyIntent: null,
    imFlagSetAtRunStart: false,
    lastUserMessageContent: null,
  });
}

const deps = {
  insertRow: () => null,
  broadcast: (_e: WsEvent) => undefined,
} as unknown as Parameters<typeof persistEngineSteer>[2];

// PHASE-4 T6: `enableAll()` / `enableNone()` and the `afterEach` that cleared
// `DOJO_STEER_GROUPS` are DELETED with the flag. Every clause below now runs against the
// one behaviour the module has — retention — instead of declaring which of two it wanted.

/**
 * Every steer this state can still deliver to the model, in DELIVERY ORDER — one per
 * iteration, exactly as the loop drains it. This is the helper the red above ran against;
 * back then its whole body was `s.pendingNudge ? [s.pendingNudge] : []`.
 */
function deliverable(s: AgentTurnState): string[] {
  const out: string[] = [];
  let q = s.steerQueue;
  for (let entry = nextSteer(q); entry != null; entry = nextSteer(q)) {
    out.push(entry.content);
    q = markSteerDelivered(q, entry);
  }
  return out;
}

const GUARD_A = '[System: your reply says you already delivered something to Barista…]';
const GUARD_B = '[Engine receipt: you DID send iMessage to Barista 2 minutes ago…]';

describe('THE ONE-SLOT LOSS', () => {
  it('two guards firing in one beat BOTH deliver', () => {
    let s = freshState();
    s = persistEngineSteer(s, { agentId: 'a1', content: GUARD_A, turnNumber: 3, floor: 'ungrounded-claim', atLoop: 1 }, deps);
    s = persistEngineSteer(s, { agentId: 'a1', content: GUARD_B, turnNumber: 3, floor: 'delivery-denial', atLoop: 1 }, deps);
    // Both were composed, both were persisted, both were logged as sent — and both can
    // still reach the model, in the order the precedence table declares.
    expect(deliverable(s)).toEqual([GUARD_A, GUARD_B]);
  });

  it('they deliver in DECLARED precedence order, not in the order they fired', () => {
    let s = freshState();
    // Advisory first, truth guard second. Precedence, not arrival, decides.
    s = persistEngineSteer(s, { agentId: 'a1', content: 'advice', turnNumber: 3, floor: 'hoarding-advisory', atLoop: 1 }, deps);
    s = persistEngineSteer(s, { agentId: 'a1', content: GUARD_A, turnNumber: 3, floor: 'ungrounded-claim', atLoop: 1 }, deps);
    expect(deliverable(s)).toEqual([GUARD_A, sys('advice')]);
  });

  it('ACROSS ITERATIONS: draining one leaves the rest queued, never dropped', () => {
    let q = emptySteerQueue();
    q = enqueueSteer(q, { floor: 'ungrounded-claim', content: 'first', atLoop: 1 });
    q = enqueueSteer(q, { floor: 'delegation-exit', content: 'second', atLoop: 1 });
    q = enqueueSteer(q, { floor: 'add-notes-stop', content: 'third', atLoop: 1 });

    // Iteration 1 delivers exactly one entry; two survive untouched.
    const one = nextSteer(q)!;
    expect(one.content).toBe(sys('first'));
    q = markSteerDelivered(q, one);
    expect(q.pending.map((e) => e.content)).toEqual([sys('second'), sys('third')]);

    // Iteration 2, then 3.
    q = markSteerDelivered(q, nextSteer(q)!);
    expect(q.pending.map((e) => e.content)).toEqual([sys('third')]);
    q = markSteerDelivered(q, nextSteer(q)!);
    expect(q.pending).toEqual([]);
  });

  it('FIFO within one priority band (the tiebreak is arrival, and it is deterministic)', () => {
    let q = emptySteerQueue();
    // Two keyed entries of the SAME floor share a priority; the earlier one wins.
    q = enqueueSteer(q, { floor: 'empty-response', content: 'sig-A', key: 'A', atLoop: 1 });
    q = enqueueSteer(q, { floor: 'empty-response', content: 'sig-B', key: 'B', atLoop: 1 });
    expect(nextSteer(q)!.content).toBe(sys('sig-A'));
  });
});

describe('the declared precedence table', () => {
  it('is a real table: unique ids, unique priorities, every priority argued', () => {
    const ids = STEER_PRECEDENCE.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    const priorities = STEER_PRECEDENCE.map((f) => f.priority);
    expect(new Set(priorities).size).toBe(priorities.length);
    for (const f of STEER_PRECEDENCE) {
      expect(f.why.length).toBeGreaterThan(10); // a priority with no argument is a number
    }
  });

  it('the retired priority stays unused and the long text hold comes after the duplicate hold', () => {
    expect(STEER_PRECEDENCE.filter((f) => f.priority === 60)).toEqual([]);
    const p = (id: string) => STEER_PRECEDENCE.find((f) => f.id === id)!.priority;
    expect(p('near-duplicate-reply')).toBeLessThan(p('long-text-reply'));
  });

  it('PHASE-6 T-PROMISE: the promise guard sits in the TRUTH band, below the three sends and above every silence floor', () => {
    const p = (id: string) => STEER_PRECEDENCE.find((f) => f.id === id)!.priority;
    // Below the three that are about something the person was told happened IN THE WORLD…
    expect(p('failed-save-claim')).toBeLessThan(p('uncommitted-promise'));
    // …and above every silence floor, because "the promise is recorded" is a statement of
    // fact and it is untrue, which outranks a turn merely ending quietly.
    expect(p('uncommitted-promise')).toBeLessThan(p('forced-reply'));
    expect(p('uncommitted-promise')).toBeLessThan(p('promise-floor'));
  });

  it('a truth guard outranks a silence floor outranks loop health outranks advice', () => {
    const p = (id: string) => STEER_PRECEDENCE.find((f) => f.id === id)!.priority;
    expect(p('ungrounded-claim')).toBeLessThan(p('forced-reply'));
    expect(p('forced-reply')).toBeLessThan(p('add-notes-stop'));
    expect(p('add-notes-stop')).toBeLessThan(p('hoarding-advisory'));
  });
});

describe('per-floor latches, keyed on QUEUE ENTRIES', () => {
  it('a floor that already fired this turn is a no-op, and the queue comes back unchanged', () => {
    const q = enqueueSteer(emptySteerQueue(), { floor: 'promise-floor', content: 'once', atLoop: 1 });
    const again = enqueueSteer(q, { floor: 'promise-floor', content: 'twice', atLoop: 2 });
    expect(again).toBe(q); // identity: nothing was built, nothing was recorded
  });

  it('THE LATCH COUNTS A STEER THAT IS STILL WAITING — this is what a boolean could not do', () => {
    const q = enqueueSteer(emptySteerQueue(), { floor: 'delegation-exit', content: 'x', atLoop: 1 });
    expect(steerFired(q, 'delegation-exit')).toBe(true);  // fired…
    expect(q.pending.map((e) => e.floor)).toEqual(['delegation-exit']);   // …and still waiting
  });

  it('a KEYED floor latches per key (the A2A enforcer: one nudge per assign id)', () => {
    let q = enqueueSteer(emptySteerQueue(), { floor: 'a2a-missed-reply', content: 'n1', key: 'assign-1', atLoop: 1 });
    q = enqueueSteer(q, { floor: 'a2a-missed-reply', content: 'n2', key: 'assign-2', atLoop: 1 });
    expect(q.pending.length).toBe(2);
    expect(steerFired(q, 'a2a-missed-reply', 'assign-1')).toBe(true);
    expect(steerFired(q, 'a2a-missed-reply', 'assign-3')).toBe(false);
    // The branch that has NO assign id latches on the empty key — §T0-PINS F's "no latch
    // at all" case, closed.
    q = enqueueSteer(q, { floor: 'a2a-missed-reply', content: 'n3', key: '', atLoop: 1 });
    const blocked = enqueueSteer(q, { floor: 'a2a-missed-reply', content: 'n4', key: '', atLoop: 2 });
    expect(blocked).toBe(q);
  });

  it('records the loop the floor fired at (the start-ack hold reads it off the entry)', () => {
    const q = enqueueSteer(emptySteerQueue(), { floor: 'start-ack', content: 'ack', atLoop: 4 });
    expect(steerFiredAtLoop(q, 'start-ack')).toBe(4);
    expect(steerFiredAtLoop(q, 'owed-interrupt')).toBeNull();
  });
});

describe('delivered-to-model is confirmed, not assumed', () => {
  function pushed(): { q: SteerQueue; entry: ReturnType<typeof nextSteer> } {
    const q = enqueueSteer(emptySteerQueue(), { floor: 'forced-reply', content: 'speak', atLoop: 1 });
    return { q, entry: nextSteer(q) };
  }

  it('a confirmed entry leaves pending', () => {
    const { q, entry } = pushed();
    const after = markSteerDelivered(q, entry!);
    expect(after.pending).toEqual([]);
  });

  it('an UNCONFIRMED push stays queued — it rides the next iteration instead of vanishing', () => {
    const { q, entry } = pushed();
    const after = markSteerAttempted(q, entry!);
    expect(after.pending.length).toBe(1);
    expect(after.pending[0].attempts).toBe(1);
  });

  it('after MAX attempts it leaves the queue, so it cannot block the drain', () => {
    let { q } = pushed();
    for (let i = 0; i < MAX_STEER_DELIVERY_ATTEMPTS; i++) q = markSteerAttempted(q, nextSteer(q)!);
    expect(q.pending).toEqual([]);
    expect(nextSteer(q)).toBeNull();
    // The latch still counts it as fired this turn.
    expect(steerFired(q, 'forced-reply')).toBe(true);
  });

  it('negative control: marking an entry this queue does not hold changes nothing', () => {
    const { q, entry } = pushed();
    const other = { ...entry!, seq: 999 };
    expect(markSteerDelivered(q, other)).toBe(q);
  });

  it('negative control: an empty queue offers nothing to drain', () => {
    expect(nextSteer(emptySteerQueue())).toBeNull();
  });

  it('a ladder giving up drops ITS OWN waiting entries', () => {
    let q = enqueueSteer(emptySteerQueue(), { floor: 'add-notes-stop', content: 'r', atLoop: 1 });
    q = clearSteerQueueFor(q, ['add-notes-stop']);
    expect(q.pending).toEqual([]);
  });

  it('HL4 2b: …and NOBODY ELSE\'S. The clear is scoped, and the unscoped spelling is gone', () => {
    // The one property the give-up rungs were missing. A truth guard filed earlier in the
    // turn and still waiting at the one-per-call drain is not the empty ladder's to burn.
    let q = enqueueSteer(emptySteerQueue(), { floor: 'ungrounded-claim', content: 'g', key: 'ob-1', atLoop: 1 });
    q = enqueueSteer(q, { floor: 'empty-response', content: 'e', atLoop: 2 });
    q = clearSteerQueueFor(q, ['output-grind', 'empty-response']);
    expect(q.pending.map((e) => e.floor)).toEqual(['ungrounded-claim']);
    // The latch is untouched: both still count as fired this turn.
    expect(q.fired.map((e) => e.floor)).toEqual(['ungrounded-claim', 'empty-response']);
  });

  it('a scope that matches nothing pending is a no-op, not a rebuild', () => {
    const q = enqueueSteer(emptySteerQueue(), { floor: 'add-notes-stop', content: 'r', atLoop: 1 });
    expect(clearSteerQueueFor(q, ['dead-end'])).toBe(q);
  });
});

// ── STRIP (PHASE-4 T6, 2026-08-02): the `STAGED ENABLEMENT — both branches` describe ──
// Four clauses died with the flag they existed to exercise:
//   • "with NO groups enabled the queue IS the single slot: the second write destroys the
//     first" — it asserted the one-slot loss still worked on demand;
//   • "a DISABLED floor still latches";
//   • "the slot-gate is live for a disabled floor and structurally dead for an enabled one";
//   • "the flag reads groups by number, so one group turns on per commit".
// requirement preserved: the latch is never staged and always on — carried by the
// `per-floor latches, keyed on QUEUE ENTRIES` describe above, which asserts the same fact
// on the only branch that now exists. The destroys-the-first clause has no requirement to
// preserve: it pinned the behaviour this phase was built to delete.
