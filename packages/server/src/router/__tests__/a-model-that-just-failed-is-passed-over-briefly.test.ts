// The hold a failed model leaves behind: a server error holds its model for the rest of the
// request that turn is serving (a new root clears it); a rate limit waits out the provider's
// own retry-after; a call that never reached the provider and a declared-patience cut hold nothing.
// The transports report a failure through the one door `settleFailedCall`, which makes the hold.
// `selectModel` walks past a held model and takes it only when every other candidate was refused.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../gateway/routes/services.js', () => ({ recordProviderError: () => undefined }));
vi.mock('../../providers/billing-breaker.js', () => ({ noteProviderFailure: () => undefined, mayDialProvider: () => true }));

import { selectModel } from '../selector.js';
import { runMigrations } from '../../db/migrations.js';
import { holdModelAfterFailure, heldAfterFailure, isRateLimited, clearRateLimits } from '../rate-limits.js';
import { settleFailedCall } from '../../agent/failed-call.js';
import { openTurnContext, endTurnContext, openTurnContextAgents } from '../../agent/turn-context.js';
import { DECLARED_PATIENCE_EXCEEDED_CODE, STREAM_IDLE_TIMEOUT_CODE, STREAM_NO_FINISH_CODE } from '../../agent/stream-patience.js';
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
  mockDb.current?.close();
  mockDb.current = null;
  vi.useRealTimers();
});

/** An enabled cloud model on `tier` at `price` per million tokens in and out, at `priority`. */
function model(id: string, price: number, tier: string, priority: number): void {
  const db = mockDb.current!;
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, is_enabled, capabilities, context_window, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'cloud', ?, ?, 1, '["text"]', 200000, ?, ?)`).run(id, id, id, price, price);
  db.prepare('INSERT INTO router_tier_models (tier_id, model_id, priority) VALUES (?, ?, ?)').run(tier, id, priority);
}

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

  it('a stream cut by the idle timer holds its model', () => {
    const agent = 'cutler';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', undefined, STREAM_IDLE_TIMEOUT_CODE);
    expect([...heldAfterFailure(agent)]).toContain('model-a');
  });

  it('a stream that ended without finishing holds its model', () => {
    const agent = 'turner';
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'model-a', undefined, STREAM_NO_FINISH_CODE);
    expect([...heldAfterFailure(agent)]).toContain('model-a');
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

describe('a held model is passed over on the walk, and taken only when nothing else answers', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('cloud', 'Cloud', 'openai', 'api_key')`).run();
  });

  function seedAgent(agent: string): void {
    mockDb.current!.prepare(`INSERT INTO agents (id, name, status, created_at) VALUES (?, ?, 'idle', datetime('now'))`).run(agent, agent);
  }

  /** The routed first pick of a turn: nothing excluded, no capability asked; `failed` sets the price cap of a retry. */
  const pick = (agent: string, failed?: string) =>
    selectModel('standard', agent, [], [], undefined, undefined, failed)?.modelId ?? null;

  it('a 500 on the first of a tier moves this request to the second', () => {
    const agent = 'weaver';
    seedAgent(agent);
    model('first-a', 1, 'standard', 0);
    model('second-b', 1, 'standard', 1);
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'first-a', facts({ class: 'server', status: 500 }));
    expect(pick(agent)).toBe('second-b');
  });

  it('the next request opens on the model that failed again', () => {
    const agent = 'cobbler';
    seedAgent(agent);
    model('first-a', 1, 'standard', 0);
    model('second-b', 1, 'standard', 1);
    const ctx = openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'first-a', facts({ class: 'server', status: 500 }));
    ctx.root = { kind: 'ask', id: 'msg-2', sourceMessageId: 'msg-2', conversationId: 'conv-1' };
    expect(pick(agent)).toBe('first-a');
  });

  it('a tier whose only model is held is still served by that model', () => {
    const agent = 'coop';
    seedAgent(agent);
    model('only-a', 1, 'standard', 0);
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'only-a', facts({ class: 'server', status: 500 }));
    expect(pick(agent)).toBe('only-a');
  });

  it('the held model is the pick when the only alternative is priced above the cap', () => {
    const agent = 'tinker';
    seedAgent(agent);
    model('held-cheap', 1, 'standard', 0);
    model('dear-b', 5, 'standard', 1);
    openTurn(agent, 'msg-1');
    holdModelAfterFailure(agent, 'held-cheap', facts({ class: 'server', status: 500 }));
    expect(pick(agent, 'held-cheap')).toBe('held-cheap');
  });
});
