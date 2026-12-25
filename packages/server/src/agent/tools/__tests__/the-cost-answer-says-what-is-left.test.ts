// The cost answer the main agent reads carries the budget: the daily line with what is left, the
// caller's own budget line over its own window, and what the request it sits in has cost so far.
// Each line appears only when its fact exists; with no budgets and no open turn the answer stays
// the total and the top spenders it gave before.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

const h = vi.hoisted(() => ({ db: null as unknown, file: '' }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => h.file,
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { recordCost } from '../../../costs/tracker.js';
import { setGlobalBudget, setAgentBudget } from '../../../costs/budget.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { appendWorkEvent } from '../../../work/store.js';
import { sqlTime } from '../../../inspect/__tests__/seed.js';
import { platformHandlers } from '../cat/platform.js';

const AGENT = 'a1';
const WORK = 'work0000-1111-2222-3333-444455556666';
let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
              VALUES ('prov', 'Prov', 'openai', 'api_key', 1, datetime('now'), datetime('now'))`).run();
  // $4 per million input tokens, $0 output: a call of 1,000,000 input tokens costs exactly $4.
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                                  max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled,
                                  created_at, updated_at)
              VALUES ('mdl', 'prov', 'Mdl', 'mdl-1', '["text","tools"]', 65536, 8192, 4.0, 0, 1,
                      datetime('now'), datetime('now'))`).run();
  db.prepare(`INSERT INTO agents (id, name, model_id, status, created_at, updated_at)
              VALUES (?, 'Helper', 'mdl', 'idle', datetime('now'), datetime('now'))`).run(AGENT);
});

afterEach(() => {
  endTurnContext(AGENT);
  db.close();
});

/** One model call costing `dollars`, through the real cost door. */
const spend = (dollars: number): void =>
  recordCost({ agentId: AGENT, modelId: 'mdl', providerId: 'prov', inputTokens: Math.round(dollars * 250_000), outputTokens: 0 });

const answer = async (): Promise<string> =>
  (await platformHandlers.cost_summary({
    agentId: AGENT, name: 'cost_summary', args: {}, callId: 'c',
    toolCall: { id: 'c', name: 'cost_summary', input: {} } as unknown as ToolCall,
  })).content;

describe('the cost answer tells the main agent what budget is left', () => {
  it('a global budget is shown with what is left of it', async () => {
    setGlobalBudget(10);
    spend(4);
    expect(await answer()).toContain('Daily budget: $4.0000 of $10.0000 used in the last 24 hours, $6.0000 left.');
  });

  it('spend past the limit reads zero left, never a negative', async () => {
    setGlobalBudget(10);
    spend(12);
    expect(await answer()).toContain('Daily budget: $12.0000 of $10.0000 used in the last 24 hours, $0.0000 left.');
  });

  it('no budget rows: the answer is the total and the top spenders, and nothing about a budget', async () => {
    db.prepare('DELETE FROM budgets').run();   // the migrations seed a default $25 global line
    spend(2.5);
    const out = await answer();
    expect(out).toBe([
      'Total spend (last 24h): $2.5000',
      '',
      'Top agents:',
      '  - Helper: $2.5000',
      '',
      'Top models:',
      '  - Mdl: $2.5000',
    ].join('\n'));
    expect(out).not.toMatch(/^Daily budget/m);
    expect(out).not.toMatch(/^Your budget/m);
  });

  it('a caller with a budget of its own is told its own window', async () => {
    setAgentBudget(AGENT, 20, 'weekly');
    spend(2);
    expect(await answer()).toContain('Your budget: $2.0000 of $20.0000 used in the last 7 days.');
  });

  it('the turn serves a piece of work: the request line sums the cost from when it was first served', async () => {
    const claimMs = Date.now() - 5 * 60_000;
    db.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES (?, 'task', ?, ?, 'owner', 'tracker', 'root-x', 'claimed', 'DO', 1, 0, ?, ?, ?)`).run(WORK, AGENT, AGENT, 'a piece of work', claimMs, claimMs);
    appendWorkEvent(WORK, 'claim_turn', AGENT, { turn_number: 1 }, claimMs);
    spend(4);
    db.prepare('UPDATE cost_records SET created_at = ?').run(sqlTime(claimMs - 60 * 60_000));   // a cost from before the request
    spend(4);
    spend(4);
    const ctx = openTurnContext(AGENT);
    ctx.root = { kind: 'ask', id: WORK, sourceMessageId: null };
    ctx.turnNumber = 1;
    expect(await answer()).toContain('Your own spend since this request began (helpers not included): $8.0000.');
  });

  it('the turn serves no work: the request line sums the cost from the turn row start', async () => {
    const startMs = Date.now() - 5 * 60_000;
    db.prepare(`INSERT INTO turns (agent_id, turn_number, kind, started_at, answered) VALUES (?, 7, 'conv', ?, 0)`).run(AGENT, sqlTime(startMs));
    spend(4);
    db.prepare('UPDATE cost_records SET created_at = ?').run(sqlTime(startMs - 60 * 60_000));   // a cost from before the turn
    spend(4);
    spend(2);
    openTurnContext(AGENT).turnNumber = 7;
    expect(await answer()).toContain('Your own spend since this request began (helpers not included): $6.0000.');
  });

  it('no turn open: nothing about a request', async () => {
    spend(1);
    expect(await answer()).not.toContain('since this request began');
  });
});
