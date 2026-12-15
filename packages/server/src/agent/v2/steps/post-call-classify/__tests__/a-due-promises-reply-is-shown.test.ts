// A turn the engine started because a promise came due is a DELIBERATE SURFACE: the agent's
// dashboard reply is the owner's answer to it, so it must be shown rather than filed as background.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {} }));

const told = vi.hoisted(() => ({ value: false }));
vi.mock('../../../../../services/raise/raises.js', () => ({ toldOnDashboard: () => told.value }));

import { advance, initState, type AgentTurnState } from '../../../state.js';
import type { PostCallClassifyContext, PostCallScratch } from '../index.js';
import { runTurnClassification } from '../turn-classification.js';

const AGENT = 'harnessbot';
const TURN = 4632;

function stateWith(): AgentTurnState {
  const base = initState({
    agentId: AGENT, contextWindow: 128_000, isAutoRouted: false,
    configuredModelId: 'test-model', turnNumber: TURN, triggeredByIMessage: false,
    triggeredByA2AReplyIntent: null, lastUserMessageContent: 'In 15 minutes, look up the score',
    lastUserMessageId: 'msg-user-1',
  } as Parameters<typeof initState>[0]);
  return advance(base, { loopCount: 2, modelId: 'test-model' });
}

/** What the engine left on the turn: the starting event, by intent, and nothing else. */
function ctxFor(originIntent: string): PostCallClassifyContext {
  return {
    agentId: AGENT, turnNumber: TURN, chosenConvKey: null,
    counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' },
    hasUnansweredUser: false, isA2ATurn: false, isEngineTurn: true, isHumanContinuation: false,
    mostRecentInbound: undefined, mostRecentIsA2A: false,
    pendingEngineEvent: { originIntent },
    result: { content: 'Still no answer; I texted again.', toolCalls: [] },
    triggerRow: undefined, turnCtx: {}, waitingConvs: [],
  } as unknown as PostCallClassifyContext;
}

const scratch: PostCallScratch = {
  persistedContent: null, interAgentTurn: false, deliberateSurfaceTurn: false,
  deliveredAsStartLine: false, hasXmlFallbackTools: false, effectiveModelIdForPersist: 'test',
};

const surfaced = (originIntent: string): boolean => {
  const sc = { ...scratch };
  runTurnClassification(stateWith(), ctxFor(originIntent), sc);
  return sc.deliberateSurfaceTurn;
};

describe('a due promise\'s dashboard reply is shown', () => {
  it('an engine turn started by a due promise is a deliberate surface', () => {
    expect(surfaced('promise_due')).toBe(true);
  });

  it('a notice wake is still not a deliberate surface', () => {
    expect(surfaced('notice')).toBe(false);
  });

  it('a scheduler engine turn is still a deliberate surface', () => {
    expect(surfaced('scheduler')).toBe(true);
  });

  it('a look turn that recorded a dashboard raise is a deliberate surface', () => {
    told.value = true;
    expect(surfaced('look')).toBe(true);
  });

  it('a look turn that recorded no dashboard raise is not a deliberate surface', () => {
    told.value = false;
    expect(surfaced('look')).toBe(false);
  });
});
