// The hold a failed model leaves behind: a server error holds its model for the rest of the
// request that turn is serving (a new root clears it); a rate limit waits out the provider's
// own retry-after; a call that never reached the provider and a declared-patience cut hold nothing.
// The transports report a failure through the one door `settleFailedCall`, which makes the hold.

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../gateway/routes/services.js', () => ({ recordProviderError: () => undefined }));
vi.mock('../../providers/billing-breaker.js', () => ({ noteProviderFailure: () => undefined }));

import { holdModelAfterFailure, heldAfterFailure, isRateLimited, clearRateLimits } from '../rate-limits.js';
import { settleFailedCall } from '../../agent/failed-call.js';
import { openTurnContext, endTurnContext, openTurnContextAgents } from '../../agent/turn-context.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE } from '../../agent/stream-patience.js';
import type { ProviderErrorFacts } from '../../agent/provider-error.js';

const facts = (over: Partial<ProviderErrorFacts>): ProviderErrorFacts => ({
  class: 'unknown', status: null, providerType: null, transportCode: null, retryAfterSeconds: null, basis: 'status', ...over,
});

function openTurn(agentId: string, rootId: string) {
  const ctx = openTurnContext(agentId);
  ctx.root = { kind: 'ask', id: rootId, sourceMessageId: rootId, conversationId: 'conv-1' };
  return ctx;
}

afterEach(() => {
  for (const a of openTurnContextAgents()) endTurnContext(a);
  clearRateLimits();
  vi.useRealTimers();
});

describe('a model that just failed is passed over for the rest of the request', () => {
  it('a 500 holds its model for the agent\'s request', () => {
    const agent = 'courier';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', facts({ class: 'server', status: 500 }));
    expect([...heldAfterFailure(agent)]).toContain('model-a');
  });

  it('the next request does not inherit the hold', () => {
    const agent = 'herald';
    const ctx = openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', facts({ class: 'server', status: 500 }));
    ctx.root = { kind: 'ask', id: 'msg-2', sourceMessageId: 'msg-2', conversationId: 'conv-1' };
    expect([...heldAfterFailure(agent)]).toEqual([]);
  });

  it('a call that never reached the provider holds nothing', () => {
    const agent = 'mason';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', facts({ class: 'network', transportCode: 'ENOTFOUND' }));
    expect([...heldAfterFailure(agent)]).toEqual([]);
  });

  it('a 429 waits out the provider\'s own retry-after', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const agent = 'scout';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', facts({ class: 'rate_limit', status: 429, retryAfterSeconds: 17 }));
    expect(isRateLimited('model-a')).toBe(true);
    vi.advanceTimersByTime(18_000);
    expect(isRateLimited('model-a')).toBe(false);
  });

  it('a declared-patience cut holds nothing', () => {
    const agent = 'porter';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', undefined, DECLARED_PATIENCE_EXCEEDED_CODE);
    expect([...heldAfterFailure(agent)]).toEqual([]);
  });

  it('a 500 reported through the failure door holds its model', () => {
    const agent = 'ledger';
    openTurn(agent, 'msg-1');
    settleFailedCall('Model call', '500 Internal Server Error', {},
      { providerId: 'p-x', agentId: agent, modelId: 'model-a', facts: facts({ class: 'server', status: 500 }) });
    expect([...heldAfterFailure(agent)]).toContain('model-a');
  });

  it('the same failure on a call its caller stopped holds nothing', () => {
    const agent = 'sentry';
    openTurn(agent, 'msg-1');
    const ac = new AbortController();
    ac.abort();
    settleFailedCall('Model call', '500 Internal Server Error', {},
      { providerId: 'p-x', agentId: agent, modelId: 'model-a', signal: ac.signal, facts: facts({ class: 'server', status: 500 }) });
    expect([...heldAfterFailure(agent)]).toEqual([]);
  });
});
