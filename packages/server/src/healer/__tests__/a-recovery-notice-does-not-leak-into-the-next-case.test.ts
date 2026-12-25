// The recovery FYI is not awaited by the agent's turn, so it is tracked: `drainRecoveryNotices` waits for one
// still on its way, and a notice never settles against a later case.

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

const held: { release: (() => void) | null } = { release: null };
vi.mock('../../agent/a2a-notice.js', () => ({
  deliverA2ANotice: vi.fn(() => new Promise<void>((resolve) => { held.release = resolve; })),
}));

import { runMigrations } from '../../db/migrations.js';
import { onAgentRecovered, drainRecoveryNotices } from '../injury-recovery.js';

describe('a recovery notice still on its way', () => {
  it('holds the drain until it has been delivered', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'idle'), ('healer', 'Healer', 'idle')").run();

    onAgentRecovered('ag', 'evidence');
    let drained = false;
    const drain = drainRecoveryNotices().then(() => { drained = true; });
    await vi.waitFor(() => expect(held.release).not.toBeNull());
    await new Promise((r) => setTimeout(r, 10));
    expect(drained, 'the notice is still held').toBe(false);

    held.release!();
    await drain;
    expect(drained).toBe(true);
    mockDb.current.close();
  });
});
