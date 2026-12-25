// The message that starts a dream cycle is the engine's own order: never read as the owner's words, and still read whole.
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
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => undefined) }) }));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../techniques/distillation.js', () => ({ runDistillationCycle: vi.fn(async () => undefined) }));
vi.mock('../../agent/system-roles.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), roleModelId: () => 'm' }));

import { runDreamingCycle } from '../maintenance.js';
import { getRecentMessages, shownOnlyAsGist } from '../../memory/store.js';
import { insertMessage } from '../../memory/message-store.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); seedDreamWorld(mockDb.current, 200000); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe("the Dreamer's order", () => {
  it('is the engine speaking, not the owner, and is not cut to a gist', async () => {
    archiveGardenTalk(4);
    await runDreamingCycle();
    const order = getRecentMessages('dreamer', 5).find((m) => m.role === 'user')!;
    expect(order.content).toContain('DREAM CYCLE');
    expect(order.origin).toMatchObject({ kind: 'engine', relation: 'engine', intent: 'dream_cycle' });
    expect(shownOnlyAsGist(order)).toBe(false);
  });

  it("an old message with no mark is still the owner's", () => {
    insertMessage({ agentId: 'primary', role: 'user', content: 'Please water the tomatoes tonight.' });
    expect(getRecentMessages('primary', 5)[0].origin).toMatchObject({ kind: 'user', relation: 'owner' });
  });
});
