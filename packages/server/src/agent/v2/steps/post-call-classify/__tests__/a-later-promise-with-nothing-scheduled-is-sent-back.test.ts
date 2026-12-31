// A reply that promises a one-time later follow-up, in a turn that set nothing up and names no open work, is sent back once.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays } from './post-call-kit.js';
import { emptySteerQueue, enqueueSteer } from '../../../steer-queue.js';

const PROMISE = "I'll remind you Friday at 9.";
/** The promise-floor steers fired by the end of this ending: their contents. */
const steersOf = async (reply: string, toolResults: Parameters<typeof endTurn>[1] = [], ...rest: unknown[]): Promise<string[]> => {
  const out = await endTurn(reply, toolResults, ...(rest as [Parameters<typeof endTurn>[2], Record<string, unknown>, Record<string, unknown>]));
  return out.state.steerQueue.fired.filter((e) => e.floor === 'promise-floor').map((e) => e.content);
};

beforeEach(() => { kit.db = fakeDb; modelSays({ promises_later_follow_up: true }); });

describe('a later promise with nothing scheduled is sent back once', () => {
  it('no tool call this turn: one steer that quotes the promise and names work_open', async () => {
    const steers = await steersOf(PROMISE);
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain("promised to follow up later ('I'll remind you Friday at 9.')");
    expect(steers[0]).toContain('work_open (a scheduled reminder)');
    expect(steers[0]).not.toContain('will not be able to');
    expect(steers[0]).toContain('no reminder is set, so the follow-up will not happen by itself');
  });

  it('other work this turn is no receipt for a later promise: a mail was sent, and it is still steered', async () => {
    const sent = { name: 'gmail_send', arguments: { to: 'landlord@example.com' } };
    expect(await steersOf("I emailed the landlord. I'll check back with you Friday.", [sent])).toHaveLength(1);
  });

  it.each([
    ['a calendar entry', { name: 'calendar_create', arguments: { title: 'Call back' } }],
    ['a moved calendar entry', { name: 'calendar_update_ms', arguments: { event_id: 'e' } }],
    ['a time given to a task', { name: 'work_update', arguments: { action: 'edit', task_id: 't', scheduled_start: '2031-03-01T09:00' } }],
    ['a pause with its end', { name: 'work_update', arguments: { action: 'status', task_id: 't', status: 'paused', resume_at: '2031-03-01T09:00' } }],
    ['a schedule paused until a day', { name: 'work_schedule', arguments: { action: 'pause', task_id: 't', resume_at: '2031-03-01' } }],
    ['a task set to work', { name: 'work_update', arguments: { action: 'status', task_id: 't', status: 'in_progress' } }],
    ['a blocked task', { name: 'work_update', arguments: { action: 'status', task_id: 't', status: 'blocked' } }],
    ['a schedule resumed', { name: 'work_schedule', arguments: { action: 'resume', task_id: 't' } }],
    ['a schedule run now', { name: 'work_schedule', arguments: { action: 'run_now', task_id: 't' } }],
  ])('%s keeps the promise: no steer', async (_, call) => {
    expect(await steersOf(PROMISE, [call])).toEqual([]);
  });

  it.each([
    ['a board list', { name: 'work_update', arguments: { action: 'list' } }],
    ['a calendar read', { name: 'calendar_agenda', arguments: {} }],
    ['a hand-in of other work', { name: 'work_update', arguments: { action: 'hand_in', task_id: 'other' } }],
    ['a new title', { name: 'work_update', arguments: { action: 'edit', task_id: 't', title: 'Call them' } }],
    ['a pause with no end', { name: 'work_update', arguments: { action: 'status', task_id: 't', status: 'paused' } }],
    ['a schedule paused with no end', { name: 'work_schedule', arguments: { action: 'pause', task_id: 't' } }],
    ['a deleted calendar entry', { name: 'calendar_delete', arguments: { event_id: 'e' } }],
  ])('%s sets nothing up: one steer', async (_, call) => {
    expect(await steersOf(PROMISE, [call])).toHaveLength(1);
  });

  it('a work_open that failed is no receipt: one steer', async () => {
    expect(await steersOf(PROMISE, [{ name: 'work_open', isError: true, content: 'Error: no title', arguments: { kind: 'task' } }])).toHaveLength(1);
  });

  it('a second promise ending in the same turn is not steered again', async () => {
    const already = enqueueSteer(emptySteerQueue(), { floor: 'promise-floor', content: '[System] earlier', atLoop: 1 });
    expect(await steersOf(PROMISE, [], already)).toEqual(['[System] earlier']);
  });

  it('the decision model leaves the question without a verdict: no steer', async () => {
    modelSays({});
    expect(await steersOf(PROMISE)).toEqual([]);
  });

  it('a reply on an engine turn is not steered', async () => {
    expect(await steersOf(PROMISE, [], undefined, {}, { isEngineTurn: true })).toEqual([]);
  });

  it('a reply that states when a reminder is set keeps its own class: the board steer, not this one', async () => {
    modelSays({ asserts_board_state: true, promises_later_follow_up: true });
    const steers = await steersOf('Your reminder is set for Friday at 9.');
    expect(steers).toHaveLength(1);
    expect(steers[0]).toContain('nothing this turn read the board');
  });
});
