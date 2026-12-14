// A task the engine paused as waiting for a reply stays paused until the agent resumes it. Its line on the task
// board gives the call that resumes it and says when to make that call.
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
import { insertMessage } from '../message-store.js';
import { createTask } from '../../tracker/schema.js';
import { setTrackerStatus } from '../../work/tracker-store.js';
import { setHold, holdOf } from '../../work/done/hold.js';
import { trackerUpdateStatus } from '../../tracker/tools.js';
import { buildWorkBoardLane } from '../work-board-lane.js';

const AGENT = 'agent-reply-pause';
const NOW = Date.parse('2026-10-15T12:00:00Z');
const REPLY_REASON = 'Waiting for a reply to its last message.';
const UNLESS_ASKED = 'Not current work: do not resume it unless asked.';
const NEWER = 'Newer messages in this conversation since this request: ';
let clock = NOW;

/** A message of the owner in `conversationId`, one minute after the last thing that happened. */
function ownerSays(id: string, content: string, conversationId = 'conv-dash'): void {
  vi.setSystemTime(clock += 60_000);
  insertMessage({
    id, agentId: AGENT, role: 'user', content, turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId,
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
}
/** A working task asked for by message `sourceMessageId`, paused with the engine's reply reason by `by`. */
function pausedForAReply(title: string, sourceMessageId: string, by = 'engine'): string {
  const id = createTask({ title, assignedTo: AGENT, createdBy: AGENT, origin: { kind: 'model', sourceMessageId, turn: 1, convKey: null } });
  setTrackerStatus(id, 'in_progress', { by: 'agent', actorId: AGENT, reason: 'started' });
  vi.setSystemTime(clock += 60_000);
  expect(setHold(id, 'paused', REPLY_REASON, by).ok).toBe(true);
  return id;
}
const resumeCall = (id: string): string =>
  `Not current work: resume it with work_update(action="status", task_id="${id.slice(0, 8)}", status="in_progress") only when a message from them is about this task.`;
const board = async (): Promise<string> => (await buildWorkBoardLane(AGENT)).activeTasks!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(clock = NOW);
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Worker', 'idle', '{}')").run(AGENT);
  db.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-dash', ?, 'dashboard', 'owner')").run(AGENT);
  db.prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-other', ?, 'imessage', '+12025550100')").run(AGENT);
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

describe('a task paused for a reply says when to resume it', () => {
  it('its line gives the call that resumes it and says when to make it', async () => {
    ownerSays('m-ask', 'Draft the newsletter intro.');
    const id = pausedForAReply('Newsletter intro', 'm-ask');
    const text = await board();
    expect(text).toMatch(/Status: paused since [^\n]+: waiting on [^\n]+ to answer\. Not current work: resume it/);
    expect(text).toContain(resumeCall(id));
    expect(text).not.toContain(UNLESS_ASKED);
  });

  it('a task the agent paused itself, and one the owner paused, keep their own words', async () => {
    ownerSays('m-a', 'Ship the order.');
    pausedForAReply('Ship the order', 'm-a', AGENT);
    ownerSays('m-b', 'Book the photographer.');
    pausedForAReply('Photographer', 'm-b', 'owner');
    ownerSays('m-later', 'Any news?');
    const text = await board();
    expect(text.split(UNLESS_ASKED).length - 1).toBe(2);
    expect(text).not.toContain('Not current work: resume it');
    expect(text).not.toContain(NEWER);
  });

  it('the call the line gives lifts the pause', async () => {
    ownerSays('m-ask', 'Draft the newsletter intro.');
    const id = pausedForAReply('Newsletter intro', 'm-ask');
    ownerSays('m-answer', 'Casual, please.');
    expect(trackerUpdateStatus(AGENT, { taskId: id.slice(0, 8), status: 'in_progress' })).toContain('[OK]');
    expect(holdOf(id)).toBeNull();
    expect(await board()).not.toContain('Status: paused');
  });
});

describe('a task paused for a reply shows that the person it waits on has written', () => {
  it('when that person writes again in that conversation, the line says so and the task stays paused', async () => {
    ownerSays('m-ask', 'Draft the newsletter intro.');
    const id = pausedForAReply('Newsletter intro', 'm-ask');
    expect(await board()).not.toContain(NEWER);
    ownerSays('m-ping', 'You there?');
    expect(await board()).toContain(`${NEWER}1, the newest `);
    expect(holdOf(id)?.kind).toBe('paused');
  });

  it('a message in another conversation, and an engine event in that conversation, are not counted', async () => {
    ownerSays('m-ask', 'Draft the newsletter intro.');
    pausedForAReply('Newsletter intro', 'm-ask');
    ownerSays('m-elsewhere', 'What is the weather?', 'conv-other');
    ownerSays('m-event', 'A helper finished.');
    mockDb.current!.prepare("UPDATE messages SET lane = 'events' WHERE id = 'm-event'").run();
    expect(await board()).not.toContain(NEWER);
  });
});
