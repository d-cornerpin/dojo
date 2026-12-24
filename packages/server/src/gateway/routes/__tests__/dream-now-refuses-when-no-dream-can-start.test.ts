// "Dream now" answers a refusal when no dream can start, not good news.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { vaultRouter } from '../vault.js';

describe('POST /dream', () => {
  it('says the Dreamer has no model', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();

    const res = await vaultRouter.request('/dream', { method: 'POST' });

    expect(await res.json()).toEqual({ ok: false, error: expect.stringContaining('the Dreamer has no model') });
  });
});
