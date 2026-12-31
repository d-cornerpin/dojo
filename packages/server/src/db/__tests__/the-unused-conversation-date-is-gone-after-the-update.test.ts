// After the update the conversations table has no affinity date, also on a box whose rows hold one.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runMigrations, migrationFileNames } from '../migrations.js';
import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';

const columns = (): string[] =>
  (doneDb().prepare("SELECT name FROM pragma_table_info('conversations')").all() as { name: string }[]).map((c) => c.name);

beforeEach(() => {
  freshDoneDb();
  runMigrations();
});

describe('the unused conversation date is gone after the update', () => {
  it('a fresh box has no such column', () => {
    expect(columns()).not.toContain('last_affinity_promo_at');
  });

  it('a lived-in box whose rows hold a date loses the column and keeps the conversations', () => {
    const fresh = columns();
    const step = migrationFileNames().find((f) => f.includes('drop_affinity_promo_date'));
    if (step) doneDb().prepare('DELETE FROM _migrations WHERE name = ?').run(step);
    if (!columns().includes('last_affinity_promo_at')) doneDb().exec('ALTER TABLE conversations ADD COLUMN last_affinity_promo_at TEXT');
    doneDb().prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id, last_affinity_promo_at)
      VALUES ('c1', 'agent-a', 'dashboard', 'owner', '2026-01-01')`).run();

    runMigrations();

    expect(columns()).not.toContain('last_affinity_promo_at');
    expect(columns()).toEqual(fresh);
    expect(doneDb().prepare('SELECT id, agent_id, channel, counterparty_id FROM conversations').all())
      .toEqual([{ id: 'c1', agent_id: 'agent-a', channel: 'dashboard', counterparty_id: 'owner' }]);
  });
});
