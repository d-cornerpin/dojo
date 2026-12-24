// The Healer is told an injured agent is back only when a completed turn shows it, never when a clock
// flipped its status.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/a2a-notice.js', () => ({ deliverA2ANotice: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import { deliverA2ANotice } from '../../agent/a2a-notice.js';
import { onAgentRecovered, drainRecoveryNotices } from '../injury-recovery.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'idle'), ('healer', 'Healer', 'idle')").run();
});

describe('what the Healer hears of a recovery', () => {
  it('nothing on a clock reset, one notice on a completed turn', async () => {
    onAgentRecovered('ag', 'cooldown');
    await drainRecoveryNotices();
    expect(deliverA2ANotice).not.toHaveBeenCalled();
    onAgentRecovered('ag', 'evidence');
    await drainRecoveryNotices();
    expect(deliverA2ANotice).toHaveBeenCalledTimes(1);
  });
});
