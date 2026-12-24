// An archive too big for one batch is read part by part: it counts as filed only when the last part is, a failed
// part starts it over, and a lost queue (a restart) still sends every part.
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

import { markDreamerArchivesProcessed, runDreamingCycle, spawnNextDreamerBatch } from '../maintenance.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

let archiveId = '';
const row = () => mockDb.current!.prepare('SELECT is_processed, attempts FROM vault_conversations WHERE id = ?').get(archiveId) as { is_processed: number; attempts: number };
const sent = (): string => handleMessage.mock.calls.at(-1)![1];
/** The Dreamer ends the batch it holds, and the next one arrives. */
async function end(status: 'complete' | 'blocked'): Promise<void> {
  const before = handleMessage.mock.calls.length;
  markDreamerArchivesProcessed('dreamer', status);
  await vi.waitFor(() => expect(handleMessage.mock.calls.length).toBeGreaterThan(before), { timeout: 3000 });
}
/** Completes parts until the archive is filed, and returns the part labels seen on the way. */
async function readToTheEnd(): Promise<string[]> {
  const labels: string[] = [];
  for (let i = 0; i < 20 && row().is_processed === 0; i++) {
    labels.push(/PART \d+( \(final\))?/.exec(sent())![0]);
    if (labels.at(-1)!.endsWith('(final)')) markDreamerArchivesProcessed('dreamer', 'complete');
    else await end('complete');
  }
  return labels;
}
const wholeRun = (labels: string[]): string[] => labels.map((_, i) => `PART ${i + 1}${i === labels.length - 1 ? ' (final)' : ''}`);

beforeEach(() => {
  handleMessage.mockClear();
  mockDb.current = new Database(':memory:');
  seedDreamWorld(mockDb.current, 32000);
  archiveId = archiveGardenTalk(40);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a split archive is filed only after its last part', () => {
  it('stays unfiled through the earlier parts', async () => {
    await runDreamingCycle();
    const labels = await readToTheEnd();
    expect(labels.length).toBeGreaterThan(2);
    expect(labels).toEqual(wholeRun(labels));
    expect(sent()).not.toContain('all included in the batch text below');
    expect(row().is_processed).toBe(1);
  });

  it('counts one attempt for a failed part and reads the archive again from the start', async () => {
    await runDreamingCycle();
    await end('complete');
    await end('blocked');
    expect(row()).toEqual({ is_processed: 0, attempts: 1 });
    expect(sent()).toContain('PART 1 ===');
    const labels = await readToTheEnd();
    expect(labels).toEqual(wholeRun(labels));
  });

  it('sends every part when the queue was lost', async () => {
    await spawnNextDreamerBatch('primary');
    const labels = await readToTheEnd();
    expect(labels.length).toBeGreaterThan(2);
    expect(labels).toEqual(wholeRun(labels));
  });
});
