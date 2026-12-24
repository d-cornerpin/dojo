// A night that removed memories says so in its report.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getReadOnlyDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPrimaryAgentId: () => 'primary', getDreamerAgentId: () => 'dreamer', isSetupCompleted: () => true,
}));
const handleMessage = vi.hoisted(() => vi.fn(async (_id: string, _text: string) => undefined));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/v2/counterparty.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), rehomeUnclaimedEngineEvents: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../memory/shape-judgment.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), settleFiller: vi.fn(async () => undefined) }));

import { runDreamingCycle, spawnNextDreamerBatch } from '../maintenance.js';
import { markConversationProcessed } from '../archive-store.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  seedDreamWorld(mockDb.current, 200000);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the dream report shows a fall in memories', () => {
  it('prints the change with its minus sign', async () => {
    const db = mockDb.current!;
    for (const id of ['one', 'two']) db.prepare("INSERT INTO vault_entries (id, agent_id, content) VALUES (?, 'primary', ?)").run(id, `memory ${id}`);
    const archiveId = archiveGardenTalk(4);
    await runDreamingCycle();
    db.prepare("UPDATE vault_entries SET is_obsolete = 1 WHERE id = 'two'").run();
    markConversationProcessed(archiveId);
    await spawnNextDreamerBatch('primary');
    const report = db.prepare('SELECT report_text, memories_extracted FROM dream_reports').get() as { report_text: string; memories_extracted: number };
    expect(report.report_text).toContain('Vault entries: 2 → 1 (-1).');
    expect(report.memories_extracted).toBe(0);
  });
});
