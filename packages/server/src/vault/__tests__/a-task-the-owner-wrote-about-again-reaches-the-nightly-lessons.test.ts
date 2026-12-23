// The census offers the Dreamer a task the owner himself wrote about again while it was open, and
// never a task a contact merely wrote in. The engine's link record (`tracker/later-instruction.ts`)
// is the only source of the words; the census keeps only the owner's own via `ownerWords`.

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
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { frictionCensus } from '../friction-census.js';
import { buildRoughTasksBatch } from '../rough-tasks-batch.js';
import { recordLesson } from '../lessons-store.js';
import { estimateTokens } from '../../memory/budget.js';
import { timeline } from '../../inspect/timeline.js';
import { insertMessage } from '../../memory/message-store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import { linkLaterInstruction } from '../../tracker/later-instruction.js';

const AGENT = 'agent-a';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const SINCE = NOW - DAY;
let n = 0;

beforeEach(() => {
  n = 0;
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'A', 'idle', '{}')").run(AGENT);
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

/** One inbound person message in a conversation, with the meta that says whose words they are. */
function personMessage(conversationId: string, channel: string, relation: string): string {
  const id = `msg-${++n}`;
  insertMessage({
    id, agentId: AGENT, role: 'user', conversationId, channel, authorized: true,
    content: `the words written on ${conversationId}`,
    inboundMeta: JSON.stringify({ channel, accountKind: 'agent', authorized: true, relation }),
  });
  return id;
}

/** A task made from an owner's request message: the task row points at the message that asked. */
function taskMadeFrom(id: string, sourceMessageId: string): void {
  mockDb.current!.prepare(
    `INSERT INTO work (id, kind, agent_id, assignee_agent, requester, requester_id, root_kind, root_id,
                       source_message_id, state, intent, wakes, closes_thread, title, goal, opened_at, updated_at, provenance)
     VALUES (?, 'task', ?, ?, 'owner', 'owner', 'tracker', ?, ?, 'claimed', 'action', 1, 0, ?, 'goal text', ?, ?, 'live')`,
  ).run(id, AGENT, AGENT, `turn:${id}`, sourceMessageId, `title of ${id}`, NOW, NOW);
}

/** The engine's own path: a task made from an owner message, a later person message in the same
 *  conversation, a turn whose root is an ask on that later message, then the link. */
function linkedTask(taskId: string, conversationId: string, later: { channel: string; relation: string }): void {
  const first = personMessage(conversationId, 'dashboard', 'owner');
  taskMadeFrom(taskId, first);
  const laterId = personMessage(conversationId, later.channel, later.relation);
  openTurnContext(AGENT).root = { kind: 'ask', id: `ask-${taskId}`, sourceMessageId: laterId, conversationId };
  linkLaterInstruction(AGENT, taskId);
  endTurnContext(AGENT);
}

/** A task with friction: a rejected claim beside `activity` events, oldest first. Returns the first activity's id. */
function taskWithAFrictionEvent(taskId: string, activityCount: number): number {
  mockDb.current!.prepare(
    `INSERT INTO work (id, kind, agent_id, assignee_agent, requester, requester_id, root_kind, root_id,
                       state, intent, wakes, closes_thread, title, goal, opened_at, updated_at, provenance)
     VALUES (?, 'task', ?, ?, 'owner', 'owner', 'tracker', ?, 'claimed', 'action', 1, 0, ?, 'goal text', ?, ?, 'live')`,
  ).run(taskId, AGENT, AGENT, `turn:${taskId}`, `title of ${taskId}`, NOW, NOW);
  const ev = mockDb.current!.prepare('INSERT INTO work_events (work_id, kind, payload, actor, created_at) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < activityCount; i++) ev.run(taskId, 'activity', JSON.stringify({ reason: `step ${i}` }), 'engine', NOW - 3600_000 + i);
  ev.run(taskId, 'claim_rejected', JSON.stringify({ note: 'not done' }), 'engine', NOW);
  return Number(ev.run(taskId, 'activity', JSON.stringify({ reason: 'oldest' }), 'engine', NOW - 7200_000).lastInsertRowid);
}

/** The id of the newer-instruction audit event the engine wrote for a task, if it wrote one. */
function newerInstructionEventId(taskId: string): number | undefined {
  const row = mockDb.current!.prepare(
    `SELECT id FROM work_events WHERE work_id = ? AND kind = 'audit'
      AND json_extract(payload, '$.entry_kind') = 'newer_instruction'`,
  ).get(taskId) as { id: number } | undefined;
  return row?.id;
}

describe('a task the owner wrote about again', () => {
  it('the owner\'s own later message reaches the census as owner_wrote_again, with the link event', () => {
    linkedTask('task-owner-wrote', 'conv-1', { channel: 'dashboard', relation: 'owner' });
    const found = frictionCensus(SINCE);
    expect(found.map((f) => f.taskId)).toEqual(['task-owner-wrote']);
    expect(found[0].kinds).toEqual(['owner_wrote_again']);
    expect(found[0].eventIds).toEqual([newerInstructionEventId('task-owner-wrote')]);
  });

  it('a contact\'s later message is recorded by the engine but never listed as friction', () => {
    linkedTask('task-contact-wrote', 'conv-2', { channel: 'imessage', relation: 'known_contact' });
    expect(newerInstructionEventId('task-contact-wrote')).toBeTypeOf('number');
    expect(frictionCensus(SINCE).map((f) => f.taskId)).not.toContain('task-contact-wrote');
  });

  it('a task nobody wrote after is not listed', () => {
    const first = personMessage('conv-quiet', 'dashboard', 'owner');
    taskMadeFrom('task-quiet', first);
    expect(frictionCensus(SINCE)).toEqual([]);
  });

  it('the batch header names the tasks the owner wrote about again, not only that they went badly', () => {
    linkedTask('task-owner-wrote', 'conv-1', { channel: 'dashboard', relation: 'owner' });
    const text = buildRoughTasksBatch(SINCE, 100_000)!.text;
    expect(text).toContain('went badly or that the owner wrote about again while they were open');
    expect(text).not.toContain('These tracker tasks went badly since the last cycle');
  });

  it('the owner\'s link event is accepted as evidence by recordLesson', async () => {
    linkedTask('task-owner-wrote', 'conv-1', { channel: 'dashboard', relation: 'owner' });
    const found = frictionCensus(SINCE);
    const written = await recordLesson({
      taskId: 'task-owner-wrote',
      cue: 'the owner corrected an open task',
      lesson: 'a later owner message on an open task is a correction to read before acting',
      evidenceEventIds: found[0].eventIds,
      confidence: 0.8,
    });
    expect(written.id).toBeTruthy();
  });
});

describe('the ROUGH TASKS batch orders the tasks that only have later words last', () => {
  it("shows the owner's own later words beside the task he wrote about again", () => {
    linkedTask('task-later-words', 'conv-later', { channel: 'dashboard', relation: 'owner' });
    const text = buildRoughTasksBatch(SINCE, 100_000)!.text;
    expect(text).toContain("Owner's later words");
    expect(text).toContain('the words written on conv-later');
  });

  it('puts a task with another kind first, whatever the two ids read', () => {
    taskWithAFrictionEvent('task-zz-claim', 0);
    linkedTask('task-aa-later', 'conv-aa', { channel: 'dashboard', relation: 'owner' });
    const text = buildRoughTasksBatch(SINCE, 100_000)!.text;
    expect(text.indexOf('── Task task-zz-claim')).toBeGreaterThan(-1);
    expect(text.indexOf('── Task task-zz-claim')).toBeLessThan(text.indexOf('── Task task-aa-later'));
  });

  it('gives a task with another kind the room its whole timeline needs, before the later words share what is left', () => {
    taskWithAFrictionEvent('task-claim-room', 20);
    linkedTask('task-later-room', 'conv-later-room', { channel: 'dashboard', relation: 'owner' });
    const budget = estimateTokens(timeline({ task_id: 'task-claim-room' }, mockDb.current!)) + 50;
    const text = buildRoughTasksBatch(SINCE, budget)!.text;
    expect(text).toContain('step 0');
  });

  it("never shows a contact's later message", () => {
    taskWithAFrictionEvent('task-claim-contact', 0);
    linkedTask('task-contact-wrote', 'conv-contact', { channel: 'imessage', relation: 'known_contact' });
    const text = buildRoughTasksBatch(SINCE, 100_000)!.text;
    expect(text).toContain('── Task task-claim-contact');
    expect(text).not.toContain('task-contact-wrote');
    expect(text).not.toContain('the words written on conv-contact');
  });
});
