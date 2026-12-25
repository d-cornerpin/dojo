// The lessons window moves on only when the Dreamer completed the ROUGH TASKS batch.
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
vi.mock('../../agent/v2/counterparty.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), rehomeUnclaimedEngineEvents: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../memory/shape-judgment.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), settleFiller: vi.fn(async () => undefined) }));
vi.mock('../../techniques/distillation.js', () => ({ runDistillationCycle: vi.fn(async () => undefined) }));
vi.mock('../../agent/system-roles.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), roleModelId: () => 'm' }));

import { runDreamingCycle, markDreamerArchivesProcessed } from '../maintenance.js';
import { advanceLessonsCensus, lessonsCensusSince } from '../rough-tasks-batch.js';
import { archiveGardenTalk, seedDreamWorld } from './helpers/dream-world.js';

const HOUR = 60 * 60 * 1000;
let lastLooked = 0;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  seedDreamWorld(mockDb.current, 200000);
  lastLooked = Date.now() - 2 * HOUR;
  advanceLessonsCensus(lastLooked);
  archiveGardenTalk(4);
  mockDb.current.prepare(
    `INSERT INTO work (id, kind, agent_id, assignee_agent, requester, requester_id, root_kind, root_id, state, intent,
                       wakes, closes_thread, title, goal, opened_at, updated_at, provenance)
     VALUES ('task-rough', 'task', 'primary', 'primary', 'owner', 'owner', 'tracker', 'primary', 'claimed', 'action', 1, 0, 'Book the venue', 'goal', ?, ?, 'live')`,
  ).run(Date.now() - HOUR, Date.now() - HOUR);
  mockDb.current.prepare("INSERT INTO work_events (work_id, kind, payload, actor, created_at) VALUES ('task-rough', 'rearm_refused', '{}', 'engine', ?)")
    .run(Date.now() - HOUR);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** The night: the archive batch is filed, then the lessons batch ends as `lessons` says. */
async function night(lessons: 'complete' | 'blocked'): Promise<void> {
  await runDreamingCycle();
  markDreamerArchivesProcessed('dreamer', 'complete');
  await vi.waitFor(() => expect(dreamerHolds()).toEqual([]));
  markDreamerArchivesProcessed('dreamer', lessons);
  await vi.waitFor(() => expect(mockDb.current!.prepare("SELECT value FROM config WHERE key = 'dream_cycle_open'").pluck().get()).not.toBe('1'));
}
const dreamerHolds = (): string[] =>
  JSON.parse(mockDb.current!.prepare("SELECT config FROM agents WHERE id = 'dreamer'").pluck().get() as string).dreamerArchiveIds;

describe('the lessons batch', () => {
  it('keeps the window when it ended blocked', async () => {
    await night('blocked');
    expect(lessonsCensusSince()).toBe(lastLooked);
  });

  it('moves the window on when it completed', async () => {
    await night('complete');
    expect(lessonsCensusSince()).toBeGreaterThan(lastLooked);
  });
});
