// A texted "yes <code>" whose code starts two waiting requests decides neither and asks for the whole code.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const { mockDb } = vi.hoisted(() => ({ mockDb: { current: null as Database.Database | null } }));
vi.mock('../../db/connection.js', async () => {
  const actual = await vi.importActual<typeof import('../../db/connection.js')>('../../db/connection.js');
  return { ...actual, getDb: () => mockDb.current! };
});
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../imessage-bridge.js', () => ({
  getSafeSenders: () => [{ address: '+13035550100', name: 'Owner', is_primary: true, sharing_level: 'open_book' }],
  findSafeSenderByAddress: (records: Array<{ address: string }>, q: string) => records.find((r) => r.address === q) ?? null,
}));

import { runMigrations } from '../../db/migrations.js';
import { handleIMCommand } from '../imessage-commands.js';

const statuses = () => mockDb.current!.prepare('SELECT status FROM healer_proposals ORDER BY id').pluck().all();

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const id of ['abcd1111-0000', 'abcd2222-0000']) {
    mockDb.current.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, surface)
      VALUES (?, 'cleanup', 'warning', 't', 'd', 'f', 'pending', 'imessage')`).run(id);
  }
});

describe('a texted code that fits two waiting requests', () => {
  it('decides neither and asks for the whole code', async () => {
    expect(await handleIMCommand('no abcd', '+13035550100')).toContain('send the whole code');
    expect(statuses()).toEqual(['pending', 'pending']);
  });

  it('a code that fits one decides that one, four characters or eight', async () => {
    await handleIMCommand('no abcd1', '+13035550100');
    expect(statuses()).toEqual(['denied', 'pending']);
    await handleIMCommand('no abcd', '+13035550100');
    expect(statuses()).toEqual(['denied', 'denied']);
  });
});
