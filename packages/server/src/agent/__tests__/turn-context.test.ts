// Proves the turn bag's contract: its keys are exactly the classified lists below,
// a fresh bag starts empty, and the cross-turn state outlives the end-of-turn clear.

import { describe, it, expect, beforeEach } from 'vitest';

import {
  openTurnContext, turnContext, endTurnContext, turnConversationScope,
  getWorkOriginForAgent, openTurnContextAgents,
} from '../turn-context.js';

import {
  turnBoundary,
} from '../turn-state.js';
import {
  activeRuns, pendingWakeups, stoppedAgents, activeAbortControllers, preemptedAgents,
  backgroundDrains, lastCompactionDividerAt, lastA2APreemptAt, agentStartTimes,
  statusHeartbeats, recoveryRunStreak,
} from '../shared-state.js';

// The facts a turn owns; a new fact belongs here only if it dies with the turn.
const THE_TURN_OWNS = [
  'agentId',
  'kind', 'convKey', 'conversationId', 'modelRequestId',
  'dialledModelId',   // the model this turn's own call really dialled; the reply's writer is named from it
  'address',   // who this turn talks to and where the reply lands
  'turnNumber', 'root', 'servedWork', 'triggerMessageId',
  'keptTo',   // the one conversation this turn's view is kept to; null shows them all
  'pickupSeq',   // the sequence high-water at pickup, read by the delegate-reply link
  'jobParked',   // the task `parkJob` parked the job on, read by `turnParkedTheJob` and finalize
  'servedJob',   // the task a job's turn starts from; the job's readers and finalize read it
  'keptOnDelivery',   // promises marked kept, closed by this turn's delivery
];

// Driver locals that cross a step boundary; a field joins this list only when its extraction lands.
const THE_DRIVER_CARRIES = [
  'startAckTimer',
  'phoneStreamBuffer',
  'phoneStreamFlushedAny',
  'phoneStreamSaid',
  'phoneStreamCallSid',
  'phoneHushedAnswer',
  'toolPhaseEndedByRepeats',
  'repeatGraceCalls',
  'mediaWordsStepOwed',
  'deferredUserReplyWithTools',
  'deferredNoteId',
  'freshTailDropWarned',
  'viewFromSeq',   // the seq of the oldest row the view shows; recall and history search read it
  'startAckSteerRequested',
  'startAckSteersInjected',
  'startAckSteerInjectedAtLoop',
  'inboundClassifiedAsWork',
  'anyToolStartedThisTurn',
  'engineStartAckDeliveredThisTurn',
  'deferredDeliveredByAck',
  'replyFiles',
  'voiceFillerFired',
  'goingIdleDetectorRanThisTurn',
  'retryAt',
  'abortHandBack',
  'servedRequest',
  'forcedReplySpent',
  'forceReplyPending',
  'pushHeld',
  'state',
  'refusedOnceSigs',
  'toolsLoadedThisTurn',
];

beforeEach(() => {
  for (const a of openTurnContextAgents()) endTurnContext(a);
});

describe('PHASE-6 T1: TurnContext — what the turn owns', () => {
  it('CENSUS: the bag holds exactly the classified fields and nothing else', () => {
    const ctx = openTurnContext('courier');
    expect(Object.keys(ctx).sort()).toEqual([...THE_TURN_OWNS, ...THE_DRIVER_CARRIES].sort());
  });

  it('the two populations do not overlap, and a carrier is a DRIVER local, not a published fact', () => {
    // A name in both lists would mean the classification has stopped meaning anything.
    expect(THE_TURN_OWNS.filter((k) => THE_DRIVER_CARRIES.includes(k))).toEqual([]);
  });

  it('a fresh bag starts empty — which is why no turn-entry clear survives', () => {
    const first = openTurnContext('courier');
    first.kind = 'a2a';
    first.turnNumber = 41;

    const second = openTurnContext('courier');
    expect(second).not.toBe(first);
    expect(second.kind).toBeUndefined();
    expect(second.turnNumber).toBeUndefined();
  });

  it('ONE CLEAR POINT: endTurnContext removes the bag, and reads answer "outside a turn"', () => {
    const ctx = openTurnContext('courier');
    ctx.root = { kind: 'ask', id: 'msg-1', sourceMessageId: 'msg-1', conversationId: 'conv-1' };
    ctx.turnNumber = 7;
    ctx.convKey = 'ck';
    expect(turnContext('courier')).toBeDefined();

    endTurnContext('courier');

    expect(turnContext('courier')).toBeUndefined();
    expect(openTurnContextAgents()).not.toContain('courier');
    expect(getWorkOriginForAgent('courier', 'model'))
      .toEqual({ kind: 'model', sourceMessageId: null, turn: null, convKey: null });
  });

  it('THE THREE-STATE CONTRACT SURVIVES: no bag / explicit null / a conversation', () => {
    // `undefined` = outside a turn, `null` = engine/A2A turn, a string = scope to it.
    expect(turnConversationScope('courier')).toBeUndefined();

    const ctx = openTurnContext('courier');
    expect(turnConversationScope('courier')).toBeUndefined();   // published nothing yet

    ctx.conversationId = null;
    expect(turnConversationScope('courier')).toBeNull();

    ctx.conversationId = 'conv-1';
    expect(turnConversationScope('courier')).toBe('conv-1');
  });

  it('one agent\'s bag is not another\'s', () => {
    const bagN4 = openTurnContext('courier');
    bagN4.kind = 'user';
    openTurnContext('herald');
    expect(turnContext('herald')!.kind).toBeUndefined();
    endTurnContext('herald');
    expect(turnContext('courier')!.kind).toBe('user');
  });
});

describe('PHASE-6 T1: the other direction — what must NOT be in the bag', () => {
  it('the twelve CROSS-TURN carriers survive endTurnContext', () => {
    const A = 'courier';
    openTurnContext(A);

    turnBoundary.set(A, 1);

    activeRuns.add(A);
    pendingWakeups.add(A);
    stoppedAgents.add(A);
    activeAbortControllers.set(A, new Set([new AbortController()]));
    preemptedAgents.add(A);
    backgroundDrains.add(A);
    lastCompactionDividerAt.set(A, 1);
    lastA2APreemptAt.set(A, 2);
    agentStartTimes.set(A, 3);
    statusHeartbeats.set(A, 0 as unknown as ReturnType<typeof setInterval>);
    recoveryRunStreak.set(A, { kind: 'k', inputsFingerprint: 'f', count: 1 });

    endTurnContext(A);

    // The bag is gone while every cross-turn counter and controller is still there.
    expect(turnContext(A)).toBeUndefined();
    const survivors = {
      turnBoundary: turnBoundary.has(A),
      activeRuns: activeRuns.has(A),
      pendingWakeups: pendingWakeups.has(A),
      stoppedAgents: stoppedAgents.has(A),
      activeAbortControllers: activeAbortControllers.has(A),
      preemptedAgents: preemptedAgents.has(A),
      backgroundDrains: backgroundDrains.has(A),
      lastCompactionDividerAt: lastCompactionDividerAt.has(A),
      lastA2APreemptAt: lastA2APreemptAt.has(A),
      agentStartTimes: agentStartTimes.has(A),
      statusHeartbeats: statusHeartbeats.has(A),
      recoveryRunStreak: recoveryRunStreak.has(A),
    };
    expect(Object.entries(survivors).filter(([, v]) => !v).map(([k]) => k)).toEqual([]);
    expect(Object.keys(survivors)).toHaveLength(12);

    for (const m of [turnBoundary,
      activeAbortControllers, lastCompactionDividerAt, lastA2APreemptAt, agentStartTimes,
      statusHeartbeats, recoveryRunStreak]) m.delete(A);
    for (const s of [activeRuns, pendingWakeups, stoppedAgents,
      preemptedAgents, backgroundDrains]) s.delete(A);
  });
});
