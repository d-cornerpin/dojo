// healer_mark_applied closes one approved change only when the reference names it: at least the eight
// characters the Healer is shown, taken literally.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const { mockDb } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null } }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => mockDb.current! };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { healerHandlers } from '../../agent/tools/cat/healer.js';

const ID = 'abcd1234-1111-2222-3333-444455556666';
const mark = (proposal_id: string) => healerHandlers.healer_mark_applied!({ agentId: 'healer', args: { proposal_id } } as never);
const applied = () => mockDb.current!.prepare('SELECT applied_at FROM healer_proposals WHERE id = ?').pluck().get(ID);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'healer')").run();
  clearPlatformConfigCache();
  mockDb.current.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status)
    VALUES (?, 'cleanup', 'warning', 't', 'd', 'f', 'approved')`).run(ID);
});

describe('a short reference marks no fix as done', () => {
  it.each(['a', 'abcd123', '________', 'abcd%%%%'])('"%s" is refused and nothing is marked', async (ref) => {
    expect((await mark(ref)).isError).toBe(true);
    expect(applied()).toBeNull();
  });

  it('the eight characters the Healer is shown still mark it', async () => {
    expect((await mark(ID.slice(0, 8))).isError).toBe(false);
    expect(applied()).not.toBeNull();
  });
});
