// A report too long for the Healer's model loses its middle: a warning cut out of it wakes the Healer in the next
// cycle, listed where it is read, and once all have been sent nobody is woken.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.setConfig({ testTimeout: 30_000 });
const { mockDb, sent } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null }, sent: [] as string[] }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; } };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async (_id: string, message: string) => { sent.push(message); return 'ran'; } }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runHealingCycle } from '../healer-agent.js';

const NAMES = Array.from({ length: 16 }, (_, i) => `broken-${String(i).padStart(2, '0')}`);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('small', 'p', 'S', 's-1', '["tools"]', 41000, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main', 'main', 'idle', 'sensei')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, classification) VALUES ('healer', 'Healer', 'small', 'idle', 'sensei')").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['healer_agent_id', 'healer'], ['healer_mode', 'active'], ['setup_completed', 'true']]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  for (const name of NAMES) {
    db.prepare("INSERT INTO agents (id, name, status, classification, updated_at) VALUES (?, ?, 'error', 'apprentice', datetime('now'))").run(name, name);
  }
  clearPlatformConfigCache();
  sent.length = 0;
});

describe('a long report on a small model', () => {
  it('every warning is sent within a few cycles, and then nobody is woken', async () => {
    await runHealingCycle();
    expect(NAMES.filter((n) => !sent[0].includes(n)).length).toBeGreaterThan(0);
    let woken = true;
    for (let cycle = 0; woken && cycle < 8; cycle++) woken = (await runHealingCycle()).llmTriggered;
    expect(woken).toBe(false);
    expect(NAMES.filter((n) => !sent.some((m) => m.includes(n)))).toEqual([]);
  });
});
