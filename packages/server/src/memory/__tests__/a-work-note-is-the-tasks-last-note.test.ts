// A note an agent writes on a task with work_note shows on its task board as that task's last note.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => { /* not exercised */ } }) }));
vi.mock('../../tracker/pm-agent.js', () => ({ ensurePMAgentRunning: () => { /* not exercised */ } }));
vi.mock('../../tracker/notify.js', () => ({ injectTaskAssignmentNotification: () => { /* not exercised */ } }));

import { runMigrations } from '../../db/migrations.js';
import { createTask, updateTask } from '../../tracker/schema.js';
import { setTrackerStatus } from '../../work/tracker-store.js';
import { trackerAddNotes, trackerUpdateStatus } from '../../tracker/tools.js';
import { buildWorkBoardLane } from '../work-board-lane.js';

const AGENT = 'agent-last-note';
const NOW = Date.parse('2026-10-15T12:00:00Z');
const ORIGIN = { kind: 'model', sourceMessageId: null, turn: 1, convKey: null };

function workingTask(title: string): string {
  const id = createTask({ title, assignedTo: AGENT, createdBy: AGENT, origin: ORIGIN });
  setTrackerStatus(id, 'in_progress', { by: 'agent', actorId: AGENT, reason: 'started' });
  return id;
}
const board = async (): Promise<string> => (await buildWorkBoardLane(AGENT)).activeTasks!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Worker', 'idle', '{}')").run(AGENT);
});
afterEach(() => { vi.useRealTimers(); });

describe('a work note is the task\'s last note', () => {
  it('a note written with work_note shows as the last note', async () => {
    const id = workingTask('Clear the inbox');
    expect(trackerAddNotes(AGENT, { taskId: id, notes: 'checked the inbox, 3 left' })).toContain('[OK]');
    expect(await board()).toContain('\n  Last note: checked the inbox, 3 left');
  });

  it('the newest of two notes is the one shown', async () => {
    const id = workingTask('Clear the inbox');
    trackerAddNotes(AGENT, { taskId: id, notes: 'checked the inbox, 3 left' });
    trackerAddNotes(AGENT, { taskId: id, notes: 'two left now' });
    const text = await board();
    expect(text).toContain('\n  Last note: two left now');
    expect(text).not.toContain('Last note: checked the inbox, 3 left');
  });

  it('a task with only an edited notes field shows the last line of that field', async () => {
    const id = workingTask('Write the summary');
    updateTask(id, { notes: 'first line\npage one is done' });
    expect(await board()).toContain('\n  Last note: page one is done');
  });
});

describe('a held task\'s reason is its last note', () => {
  it('a blocked task shows the reason it was blocked with', async () => {
    const id = workingTask('Print the labels');
    expect(trackerUpdateStatus(AGENT, { taskId: id, status: 'blocked', notes: 'waiting on the printer driver download' })).toContain('[OK]');
    expect(await board()).toContain('\n  Last note: waiting on the printer driver download');
  });

  it('a paused task shows what it waits for', async () => {
    const id = workingTask('Ship the order');
    expect(trackerUpdateStatus(AGENT, { taskId: id, status: 'paused', notes: 'waiting for the vendor to send the tracking number' })).toContain('[OK]');
    expect(await board()).toContain('\n  Last note: waiting for the vendor to send the tracking number');
  });

  it('while the task is held, a newer work note does not replace the reason', async () => {
    const id = workingTask('Print the labels');
    trackerUpdateStatus(AGENT, { taskId: id, status: 'blocked', notes: 'waiting on the printer driver download' });
    trackerAddNotes(AGENT, { taskId: id, notes: 'tried again, still down' });
    const text = await board();
    expect(text).toContain('\n  Last note: waiting on the printer driver download');
    expect(text).not.toContain('Last note: tried again, still down');
  });
});