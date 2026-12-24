// When the Healer's daily run closes a waiting change whose problem went away, the card under the orb counts again:
// it says how many changes still wait. Driven through runHealingCycle on the real migration chain.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

vi.setConfig({ testTimeout: 30_000 });
const { mockDb } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null } }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; } };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runHealingCycle } from '../healer-agent.js';
import { tellOwnerHealerAsks } from '../owner-notices.js';
import { servedOwnerNotices } from '../owner-notice-kinds.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main', 'main', 'idle', 'sensei'), ('healer', 'Healer', 'idle', 'sensei'), ('x', 'helper x', 'idle', 'apprentice')").run();
  for (const [k, v] of [['primary_agent_id', 'main'], ['healer_agent_id', 'healer'], ['healer_mode', 'active'], ['setup_completed', 'true']]) {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  clearPlatformConfigCache();
});

describe('a change the Healer closes itself leaves the card count true', () => {
  it('a change whose problem went away is counted off the card by the daily run', async () => {
    const propose = mockDb.current!.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, agent_id)
      VALUES (?, 'cleanup', 'warning', 't', 'd', 'f', 'pending', ?)`);
    propose.run('gone', 'x');
    propose.run('kept', null);
    tellOwnerHealerAsks(true);
    expect(servedOwnerNotices().filter((c) => c.cardKey === 'healerask')[0].words).toContain('2 changes');
    await runHealingCycle();
    const cards = servedOwnerNotices().filter((c) => c.cardKey === 'healerask');
    expect(cards).toHaveLength(1);
    expect(cards[0].words).toContain('a change');
  });

  it('a run with a check missing from its report closes no change as cleared', async () => {
    const db = mockDb.current!;
    db.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, agent_id)
      VALUES ('kept', 'cleanup', 'warning', 't', 'd', 'f', 'pending', 'x')`).run();
    db.exec('ALTER TABLE vault_conversations RENAME TO vault_conversations_gone');   // the dream check now throws
    await runHealingCycle();
    expect(db.prepare("SELECT status FROM healer_proposals WHERE id = 'kept'").pluck().get()).toBe('pending');
  });
});
