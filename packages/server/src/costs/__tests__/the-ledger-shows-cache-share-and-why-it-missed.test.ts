// ════════════════════════════════════════════════════════════════════════════════════════
// THE LEDGER SHOWS THE CACHE SHARE AND WHY IT MISSED.
//
// `getCostSummary` carries `cacheShare`: one share for the period over the agent turn calls on
// paid models whose provider reported cache figures (the share counts cache creation in the
// denominator), and each 0-read turn counted by cause against the same agent's previous turn: a
// pause of 5 minutes or more, a model change, a cause not recorded. A NULL cache column means
// "the provider reported nothing", never a miss; a free model's rows are left out; the first row
// of an agent is never a miss; no qualifying rows leaves the share null.
// ════════════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-cache-share-ledger');

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-cache-share-ledger');
  return {
    homeDir: (): string => dir,
    dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs),
  };
});

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-cache-share-ledger', 'dojo.db'),
  };
});

const { broadcasts } = vi.hoisted(() => ({
  broadcasts: [] as Array<{ type: string; data?: Record<string, unknown> }>,
}));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: { type: string; data?: Record<string, unknown> }) => { broadcasts.push(e); },
  stampPersistedRow: (e: unknown) => e,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:child_process')>();
  const record = (): string => '';
  return { ...orig, default: { ...orig, execSync: record, execFileSync: record }, execSync: record, execFileSync: record };
});
vi.mock('../../services/imessage-run.js', async (importOriginal) => {
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    runMessagesProgram: async (): Promise<string> => '',
    wasCutByTheStop: () => false,
  };
});

import { runMigrations } from '../../db/migrations.js';
import { getCostSummary } from '../tracker.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  broadcasts.length = 0;
  seed();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

function seed(): void {
  const d = db();
  // A paid model is a model of a provider of type 'anthropic' whose cost_per_unit is not 0;
  // a model on the ollama provider costs nothing.
  d.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
             VALUES ('paid', 'Paid', 'anthropic', 'api_key', 1, datetime('now'), datetime('now'))`).run();
  d.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
             VALUES ('free', 'Free', 'ollama', 'none', 1, datetime('now'), datetime('now'))`).run();
  const model = (id: string, providerId: string) => d.prepare(`
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                        max_output_tokens, input_cost_per_m, output_cost_per_m, cost_per_unit, is_enabled,
                        created_at, updated_at)
    VALUES (?, ?, ?, ?, '["text","tools"]', 65536, 8192, 1.0, 0, 1.0, 1, datetime('now'), datetime('now'))
  `).run(id, providerId, id, `${id}-api`);
  model('paid1', 'paid');
  model('paid2', 'paid');
  model('free1', 'free');
}

/**
 * One agent-turn ledger row, inserted directly so the cache columns and times are exact.
 * `at` is a `datetime('now', ...)` modifier; `read` null means the provider reported nothing.
 */
function turnRow(row: { id: string; agent?: string; model?: string; read: number | null; input?: number; creation?: number | null; at?: string }): void {
  const agentId = row.agent ?? 'a1';
  const modelId = row.model ?? 'paid1';
  const providerId = (db().prepare('SELECT provider_id AS p FROM models WHERE id = ?').get(modelId) as { p: string }).p;
  db().prepare(`
    INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd,
                              cache_read_tokens, cache_creation_tokens, call_purpose, created_at)
    VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 'agent_turn', datetime('now', ?))
  `).run(row.id, agentId, modelId, providerId, row.input ?? 100, row.read, row.creation ?? null, row.at ?? '0 seconds');
}

describe('the ledger shows the cache share and why it missed', () => {
  it('the cache share counts cache creation in the denominator', () => {
    turnRow({ id: 'r1', read: 600, input: 300, creation: 100 });
    expect(getCostSummary('24h').cacheShare?.share).toBe(0.6);
  });

  it('a row whose provider reported no cache figures is left out and is not a miss', () => {
    turnRow({ id: 'r1', read: 400, input: 100 });
    turnRow({ id: 'r2', read: null, input: 900, at: '-2 minutes' });
    const share = getCostSummary('24h').cacheShare;
    expect(share?.share).toBe(0.8);
    expect(share?.misses).toEqual({ pause: 0, model: 0, other: 0 });
  });

  it('a free model\'s rows are left out', () => {
    turnRow({ id: 'r1', read: 400, input: 100 });
    turnRow({ id: 'r2', model: 'free1', read: 900, input: 100, at: '-2 minutes' });
    expect(getCostSummary('24h').cacheShare?.share).toBe(0.8);
  });

  it('a 0-read turn is a pause after 5 minutes idle, a model change after a switch, and other otherwise', () => {
    turnRow({ id: 'r1', read: 500, input: 500, at: '-10 minutes' });    // first row: never a miss
    turnRow({ id: 'r2', read: 0, at: '-4 minutes' });                   // 6 minutes after r1: pause
    turnRow({ id: 'r3', read: 0, at: '-3 minutes' });                   // a minute later, same model: other
    turnRow({ id: 'r4', model: 'paid2', read: 0, at: '-2 minutes' });   // a minute later, model changed
    expect(getCostSummary('24h').cacheShare?.misses).toEqual({ pause: 1, model: 1, other: 1 });
  });

  it('the first row of an agent is never a miss', () => {
    turnRow({ id: 'r1', read: 0 });
    turnRow({ id: 'r2', agent: 'a2', read: 0, at: '-2 minutes' });
    expect(getCostSummary('24h').cacheShare?.misses).toEqual({ pause: 0, model: 0, other: 0 });
  });

  it('a row outside the period is left out', () => {
    turnRow({ id: 'r1', read: 400, input: 100 });
    turnRow({ id: 'r-old', read: 900, input: 100, at: '-2 days' });
    expect(getCostSummary('24h').cacheShare?.share).toBe(0.8);
  });

  it('no qualifying rows leaves the cache share null', () => {
    turnRow({ id: 'r1', read: null });
    expect(getCostSummary('24h').cacheShare).toBeNull();
  });
});
