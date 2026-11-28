// `call_purpose` records the purpose of a call, even when `request_type` holds a router tier.
// Checks tiered turns and dials, unchanged `request_type` values, and NULL for an undeclared dial.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-call-purpose', 'dojo.db'),
  };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { recordCost } from '../tracker.js';

const db = (): Database.Database => mockDb.current!;

// One provider, one model and one agent: the minimum rows `recordCost` needs.
function seed(): void {
  const d = db();
  d.prepare(`
    INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
    VALUES ('prov', 'Prov', 'openai', 'api_key', 1, datetime('now'), datetime('now'))
  `).run();
  d.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                        max_output_tokens, input_cost_per_m, output_cost_per_m,
                        is_enabled, created_at, updated_at)
    VALUES ('mdl', 'prov', 'Mdl', 'mdl-1', '["text","tools"]', 65536, 8192, 1.0, 3.0, 1,
            datetime('now'), datetime('now'))
  `).run();
  d.prepare(`
    INSERT INTO agents (id, name, model_id, status, created_at, updated_at)
    VALUES ('ag', 'Ag', 'mdl', 'idle', datetime('now'), datetime('now'))
  `).run();
}

// Records one call the way `agent/model.ts` does and reads both stored columns back.
function recordAndRead(
  routerTier: string | undefined,
  purpose: string | undefined,
): { requestType: string | null; callPurpose: string | null } {
  recordCost({
    agentId: 'ag', modelId: 'mdl', providerId: 'prov',
    inputTokens: 1_000, outputTokens: 100, latencyMs: 2_000,
    // Copied from production: the test drives the same expression the real call sites use.
    requestType: routerTier ?? purpose ?? 'completion',
    callPurpose: purpose,
  });
  const row = db().prepare(
    'SELECT request_type AS requestType, call_purpose AS callPurpose FROM cost_records ORDER BY rowid DESC LIMIT 1',
  ).get() as { requestType: string | null; callPurpose: string | null };
  return row;
}

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  seed();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('the row a router tier used to make unreadable', () => {
  it('RED-CRITICAL: a TIERED AGENT TURN still says it was a turn', () => {
    const row = recordAndRead('light', 'agent_turn');
    expect(
      row.callPurpose,
      'a served agent turn that went through the auto-router records only the TIER, so no '
      + 'predicate on this table can find real turns — which is the consumer question BACKLOG '
      + 'line 61 was filed about, and the size heuristic it says the kit fell back to twice.',
    ).toBe('agent_turn');
  });

  it('every router tier, not just the one we happened to pick', () => {
    for (const tier of ['light', 'standard', 'heavy', 'budget_fallback']) {
      expect(recordAndRead(tier, 'agent_turn').callPurpose).toBe('agent_turn');
    }
  });

  it('a TIERED UTILITY DIAL is distinguishable from a tiered turn — the other half of the ask', () => {
    // The same tier on both rows, so only `call_purpose` can tell a turn from a utility dial.
    const turn = recordAndRead('heavy', 'agent_turn');
    const dial = recordAndRead('heavy', 'memory_summarize');
    expect(turn.requestType).toBe(dial.requestType);
    expect(turn.callPurpose).not.toBe(dial.callPurpose);
    expect(dial.callPurpose).toBe('memory_summarize');
  });

  it('an UNTIERED turn is a turn on both axes', () => {
    expect(recordAndRead(undefined, 'agent_turn'))
      .toEqual({ requestType: 'agent_turn', callPurpose: 'agent_turn' });
  });
});

describe('`request_type` is not re-pointed — the old column still answers the old way', () => {
  it('every shape stores exactly what the unchanged expression produces', () => {
    expect(recordAndRead('light', 'agent_turn').requestType).toBe('light');
    expect(recordAndRead(undefined, 'ask_title').requestType).toBe('ask_title');
    expect(recordAndRead(undefined, undefined).requestType).toBe('completion');
    expect(recordAndRead('budget_fallback', undefined).requestType).toBe('budget_fallback');
  });
});

describe('NULL is a fact about the row, not a missing value', () => {
  it('RED-CRITICAL: an UNDECLARED dial stores NULL — the writer never invents a purpose', () => {
    const row = recordAndRead(undefined, undefined);
    expect(
      row.callPurpose,
      "an undeclared dial stored a purpose it never declared. `'completion'` here would be the "
      + 'writer reconstructing from `request_type` the fact the caller withheld, which puts a '
      + 'plausible fiction in the column this change exists to make trustworthy.',
    ).toBeNull();
  });

  it('a tiered undeclared dial is also NULL — the tier is not a purpose either', () => {
    expect(recordAndRead('standard', undefined).callPurpose).toBeNull();
  });
});
