// The nightly run opens the waiting conversations one at a time: no read of the archive brings the text of two,
// and the Dreamer still gets every one of them, oldest first.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPrimaryAgentId: () => 'primary', getDreamerAgentId: () => 'dreamer', isSetupCompleted: () => true,
}));
const handleMessage = vi.hoisted(() => vi.fn(async (_id: string, _text: string) => undefined));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/v2/counterparty.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), rehomeUnclaimedEngineEvents: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../memory/shape-judgment.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), settleFiller: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import { archiveConversation } from '../archive-store.js';
import { runDreamingCycle } from '../maintenance.js';

const PLANS = ['tomatoes along the north fence', 'a drip line for the raised beds', 'compost delivered before spring'];
let mostTextsInOneRead = 0;

beforeEach(() => {
  handleMessage.mockClear();
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations(db);
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["text"]', 200000, 4096, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('primary', 'Main', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', 'primary', '{}')").run();
  for (const plan of PLANS) {
    archiveConversation({ agentId: 'primary', messages: [{ id: plan, role: 'user', content: `Please remember the plan: ${plan}.` }],
      messageCount: 1, tokenCount: 100, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 10:00:00' });
  }
  // Every read the run makes is watched for how many conversation texts it brings into memory at once.
  mostTextsInOneRead = 0;
  const count = (rows: unknown[]) => {
    mostTextsInOneRead = Math.max(mostTextsInOneRead, rows.filter((r) => typeof (r as { messages?: unknown } | undefined)?.messages === 'string').length);
  };
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    statement.all = (...args: unknown[]) => { const rows = all(...args); count(rows); return rows; };
    return statement;
  }) as typeof db.prepare);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the nightly run opens the waiting conversations one at a time', () => {
  it('reads one text per query and hands the Dreamer all of them, oldest first', async () => {
    await runDreamingCycle();
    await vi.waitFor(() => expect(handleMessage).toHaveBeenCalledTimes(1));
    const text = handleMessage.mock.calls[0][1];
    const places = PLANS.map((plan) => text.indexOf(plan));
    expect(places.every((at) => at >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(mostTextsInOneRead).toBeLessThanOrEqual(1);
  });
});
