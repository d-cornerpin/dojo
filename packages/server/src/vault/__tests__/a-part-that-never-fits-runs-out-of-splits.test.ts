// A split archive whose later part keeps overflowing the Dreamer's model is re-split a few times and then given up,
// although the parts before it finish each time.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getReadOnlyDb: () => mockDb.current!, getDbPath: () => ':memory:',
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

import { markDreamerArchivesProcessed, recoverDreamerFromContextOverflow, runDreamingCycle } from '../maintenance.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

beforeEach(() => {
  handleMessage.mockClear();
  mockDb.current = new Database(':memory:');
  seedDreamWorld(mockDb.current, 32000);
  archiveGardenTalk(40);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a part that never fits', () => {
  it('runs out of splits after three', async () => {
    await runDreamingCycle();
    const recovered: boolean[] = [];
    for (let i = 0; i < 6 && recovered.at(-1) !== false; i++) {
      // The first part finishes, and the one after it overflows.
      const before = handleMessage.mock.calls.length;
      markDreamerArchivesProcessed('dreamer', 'complete');
      await vi.waitFor(() => expect(handleMessage.mock.calls.length).toBeGreaterThan(before), { timeout: 3000 });
      recovered.push(await recoverDreamerFromContextOverflow('dreamer', 'context length exceeded'));
    }
    expect(recovered).toEqual([true, true, true, false]);
  });
});
