// A final reply addressed to `system` from the worker holding the task the engine opened on that thread is
// taken by the engine and hands the task in on the reply's own ledger row; nothing is stored and no agent row is needed.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran', isRunning: () => false }) }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { deliverA2AMessage } from '../../../agent/a2a-transport.js';
import { latestHandIn } from '../record.js';
import { freshBoard, call, stateOf, WORKER, OTHER } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const NOT_FOUND = 'No agent found with ID or name "system"';
const BATCH = 'Technique distillation (engine, one batch per dreaming cycle). Author a DRAFT technique for each listed pattern. When the drafts exist you are done.';

let seq = 0;

/** The engine's own request on a fresh thread. An ASSIGN opens the task the worker will answer. */
async function engineAsks(intent: 'ASSIGN' | 'QUESTION', sender = 'system'): Promise<{ taskId?: string; threadId: string }> {
  freshBoard();
  const threadId = `thr-engine-${++seq}`;
  const res = await deliverA2AMessage({ intent, threadId, requiresResponse: true, payload: BATCH, toAgent: WORKER, fromAgent: sender });
  if (!res.delivered) throw new Error(`the engine ${intent} was not delivered: ${res.reason}`);
  return { taskId: res.autoCreatedTaskId, threadId: res.threadId };
}

const reply = (intent: string, threadId: string, payload: string) =>
  call(WORKER, 'send_to_agent', { agent: 'system', intent, payload, thread_id: threadId });

const replyDelivery = (): string | undefined => (doneDb().prepare(
  "SELECT id FROM deliveries WHERE agent_id = ? AND tool = 'send_to_agent' ORDER BY rowid DESC LIMIT 1",
).get(WORKER) as { id: string } | undefined)?.id;

const messageIds = (threadId: string): string[] =>
  (doneDb().prepare('SELECT id FROM messages WHERE a2a_thread_id = ? ORDER BY rowid').all(threadId) as Array<{ id: string }>).map((m) => m.id);

const handedInEvents = (): number =>
  (doneDb().prepare("SELECT COUNT(*) AS c FROM work_events WHERE kind = 'handed_in'").get() as { c: number }).c;

describe('a final reply to the engine\'s own request hands its task in', () => {
  it('after the engine\'s ASSIGN a COMPLETE to system is not an error, and the task is handed in finished', async () => {
    const a = await engineAsks('ASSIGN');
    if (!a.taskId) throw new Error('the engine ASSIGN opened no task');
    const r = await reply('COMPLETE', a.threadId, 'Three drafts are saved; the batch is done.');
    expect(r.isError, r.content).toBe(false);
    expect(stateOf(a.taskId)).toBe('handed_in');
    expect(latestHandIn(a.taskId)).toMatchObject({ outcome: 'finished', filedBy: 'engine' });
    expect(latestHandIn(a.taskId)?.items.map((i) => i.ref)).toEqual([replyDelivery()]);
  });

  it('the taken COMPLETE\'s tool result says the engine took it, not that a peer was delivered to', async () => {
    const a = await engineAsks('ASSIGN');
    const r = await reply('COMPLETE', a.threadId, 'Three drafts are saved; the batch is done.');
    expect(r.isError, r.content).toBe(false);
    expect(r.content).not.toContain('delivered to');
    expect(r.content).toContain('engine took');
  });

  it('a COMPLETE the hand-in refuses is told so: the task is still open', async () => {
    const a = await engineAsks('ASSIGN');
    if (!a.taskId) throw new Error('the engine ASSIGN opened no task');
    doneDb().prepare(`UPDATE work SET measure_json = '{"unit":"drafts"}', measure_initial = 3, measure_remaining = 2 WHERE id = ?`).run(a.taskId);
    const r = await reply('COMPLETE', a.threadId, 'Three drafts are saved; the batch is done.');
    expect(r.content).toContain('is NOT handed in and is still open');
    expect(r.content).toContain('Refused:');
    expect(stateOf(a.taskId)).not.toBe('handed_in');
  });

  it('after the engine\'s ASSIGN a FAIL to system hands the task in as can\'t be done', async () => {
    const a = await engineAsks('ASSIGN');
    if (!a.taskId) throw new Error('the engine ASSIGN opened no task');
    const r = await reply('FAIL', a.threadId, 'The patterns name tasks I cannot open; there is nothing to distill.');
    expect(r.isError, r.content).toBe(false);
    expect(stateOf(a.taskId)).toBe('handed_in');
    expect(latestHandIn(a.taskId)?.outcome).toBe('cant_be_done');
  });

  it('the taken reply stores no message row for any agent on the thread besides the engine\'s request', async () => {
    const a = await engineAsks('ASSIGN');
    const before = messageIds(a.threadId);
    expect(before.length).toBeGreaterThan(0);
    const r = await reply('COMPLETE', a.threadId, 'Three drafts are saved; the batch is done.');
    expect(r.isError, r.content).toBe(false);
    expect(messageIds(a.threadId)).toEqual(before);
  });

  it('a COMPLETE to system on a thread the engine never wrote on is still an error', async () => {
    freshBoard();
    const r = await reply('COMPLETE', 'thr-engine-none', 'Three drafts are saved; the batch is done.');
    expect(r.isError).toBe(true);
    expect(r.content).toContain(NOT_FOUND);
  });

  it('after an engine QUESTION that opened no task, an ANSWER or a COMPLETE to system is still today\'s error and nothing hands in', async () => {
    const a = await engineAsks('QUESTION');
    expect(a.taskId).toBeUndefined();
    for (const intent of ['ANSWER', 'COMPLETE']) {
      const r = await reply(intent, a.threadId, 'Three drafts are saved; the batch is done.');
      expect(r.isError, r.content).toBe(true);
      expect(r.content).toContain(NOT_FOUND);
    }
    expect(handedInEvents()).toBe(0);
  });

  it('a COMPLETE to system on a thread where another agent asked for the work is not taken by the engine', async () => {
    const a = await engineAsks('ASSIGN', OTHER);
    if (!a.taskId) throw new Error('the ASSIGN opened no task');
    const before = stateOf(a.taskId);
    const r = await reply('COMPLETE', a.threadId, 'Three drafts are saved; the batch is done.');
    expect(r.isError, r.content).toBe(true);
    expect(r.content).toContain(NOT_FOUND);
    expect(stateOf(a.taskId)).toBe(before);
    expect(handedInEvents()).toBe(0);
  });
});
