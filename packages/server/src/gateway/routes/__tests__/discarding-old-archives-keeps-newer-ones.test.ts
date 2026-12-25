// Discarding archives older than a day keeps one made later on the cutoff date. Driven through the discard route.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

import { runMigrations } from '../../../db/migrations.js';
import { vaultRouter } from '../vault.js';

afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); });

describe('discarding old archives', () => {
  it('empties the one from before the cutoff and keeps the one made later that day', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-18T09:00:00Z') });
    const add = mockDb.current.prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, created_at)
      VALUES (?, 'a1', '[{}]', 1, 1, ?, ?, 0, ?)`);
    for (const [id, at] of [['older', '2026-12-17 08:00:00'], ['newer', '2026-12-17 21:00:00']]) add.run(id, at, at, at);
    const res = await vaultRouter.request('/conversations/discard', { method: 'POST', body: JSON.stringify({ olderThanDays: 1 }) });
    expect(await res.json()).toMatchObject({ ok: true, data: { deleted: 1 } });
    expect(mockDb.current.prepare('SELECT id FROM vault_conversations WHERE is_processed = 0').all()).toEqual([{ id: 'newer' }]);
  });
});
