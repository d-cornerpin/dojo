// The daily cycle wakes the Healer for a warning it was not yet woken for, never again for the same one; a
// second new warning wakes it again, a warning seen while it could not be woken still wakes it later, and one that clears and returns wakes it again. Driven through runHealingCycle on the real migration chain.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.setConfig({ testTimeout: 30_000 });
const { mockDb, wake } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null }, wake: { calls: [] as string[] } }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; } };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async (id: string) => { wake.calls.push(id); } }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runHealingCycle } from '../healer-agent.js';

const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
const broken = (id: string): void => {
  mockDb.current!.prepare("INSERT INTO agents (id, name, status, classification, updated_at) VALUES (?, ?, 'error', 'apprentice', ?)").run(id, `helper ${id}`, ago(10));
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main', 'main', 'idle', 'sensei'), ('healer', 'Healer', 'idle', 'sensei')").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['healer_agent_id', 'healer'], ['healer_mode', 'active'], ['setup_completed', 'true']]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  clearPlatformConfigCache();
  wake.calls = [];
});

describe('the Healer is woken only for something new', () => {
  it('the same warning on the next run wakes nobody; a new one does', async () => {
    broken('a');
    expect((await runHealingCycle()).llmTriggered).toBe(true);
    expect((await runHealingCycle()).llmTriggered).toBe(false);
    broken('b');
    expect((await runHealingCycle()).llmTriggered).toBe(true);
    expect(wake.calls).toEqual(['healer', 'healer']);
  });

  it('a warning first seen in monitor mode wakes the Healer once the mode turns active', async () => {
    mockDb.current!.prepare("UPDATE config SET value = 'monitor' WHERE key = 'healer_mode'").run();
    clearPlatformConfigCache();
    broken('c');
    expect((await runHealingCycle()).llmTriggered).toBe(false);
    mockDb.current!.prepare("UPDATE config SET value = 'active' WHERE key = 'healer_mode'").run();
    clearPlatformConfigCache();
    expect((await runHealingCycle()).llmTriggered).toBe(true);
    expect(wake.calls).toEqual(['healer']);
  });

  it('a warning that clears and later comes back wakes the Healer again', async () => {
    broken('d');
    expect((await runHealingCycle()).llmTriggered).toBe(true);
    mockDb.current!.prepare("UPDATE agents SET status = 'idle' WHERE id = 'd'").run();
    expect((await runHealingCycle()).llmTriggered).toBe(false);
    mockDb.current!.prepare("UPDATE agents SET status = 'error', updated_at = ? WHERE id = 'd'").run(ago(10));
    expect((await runHealingCycle()).llmTriggered).toBe(true);
    expect(wake.calls).toEqual(['healer', 'healer']);
  });
  it('an approved fix in words wakes the Healer; an approved stored call does not, the Dojo runs it', async () => {
    const propose = mockDb.current!.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, approval_args_json)
      VALUES (?, 'x', 'warning', 't', 'd', 'f', 'approved', ?)`);
    propose.run('stored', '{"argv":["rm","/tmp/a.log"]}');
    expect((await runHealingCycle()).llmTriggered).toBe(false);
    propose.run('words', null);
    expect((await runHealingCycle()).llmTriggered).toBe(true);
  });
});
