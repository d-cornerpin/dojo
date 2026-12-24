// A cycle rebuilt after a restart never read the rough tasks, so it leaves the lessons window where it was.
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

import { spawnNextDreamerBatch } from '../maintenance.js';
import { advanceLessonsCensus, lessonsCensusSince } from '../rough-tasks-batch.js';
import { markConversationProcessed } from '../archive-store.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  seedDreamWorld(mockDb.current, 200000);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a restarted cycle leaves the lessons window', () => {
  it('finishes without moving the window on', async () => {
    const lastLooked = Date.parse('2026-11-16T03:00:00Z');
    advanceLessonsCensus(lastLooked);
    const archiveId = archiveGardenTalk(4);
    await spawnNextDreamerBatch('primary');   // no queue in memory: the state after a restart
    markConversationProcessed(archiveId);
    await spawnNextDreamerBatch('primary');
    expect(lessonsCensusSince()).toBe(lastLooked);
  });
});
