// An engine event already written when a call starts does not start a turn between the caller's sentences, whichever
// door wakes the agent: it is served once the call ends. The caller's own words, and a reminder or scheduled run that comes
// due, are served at once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const turns = vi.hoisted(() => vi.fn(async (_agentId: string) => {}));
vi.mock('../loop.js', () => ({ runV2Turn: turns }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../twilio/client.js', () => ({ endCall: async () => ({ ok: true }) }));
const { MAIN, scratchDojo } = await import('../../tools/__tests__/scratch-dojo.js');
await scratchDojo('event-call');
const { getDb } = await import('../../../db/connection.js');
const { insertMessage, insertEngineEventIfAbsent } = await import('../../../memory/message-store.js');
const { getAgentRuntime } = await import('../../runtime.js');
const { pendingWakeups, activeRuns } = await import('../../shared-state.js');
const { getPendingEngineEvent } = await import('../counterparty.js');
const { armOwedClock, dueOf } = await import('../owed.js');
const { CallSession, registerCallSession, endCallSession } = await import('../../../twilio/call-session.js');

const event = (): void => { insertEngineEventIfAbsent({ id: 'ev-1', agentId: MAIN, content: '[SOURCE: AGENT NOTICE from Mail] A send failed.', sourceAgentId: null, originIntent: 'delivery_failure_owed', work: null }); };
const callStarts = (): void => registerCallSession(new CallSession({
  callSid: 'CA1', streamSid: 'MZ1', direction: 'inbound', fromNumber: '+15550001111', toNumber: '+15550002222', send: () => {},
}));
const callerSays = (content: string): void => { insertMessage({ agentId: MAIN, role: 'user', content, channel: 'dashboard', senderId: 'owner', authorized: true }); };

beforeEach(() => {
  vi.useFakeTimers({ now: Math.ceil(Date.now() / 1000) * 1000 });
  for (const table of ['work_events', 'work', 'messages', 'turns']) getDb().prepare(`DELETE FROM ${table}`).run();
  turns.mockReset();
  turns.mockImplementation(async (id: string) => {
    getDb().prepare('UPDATE messages SET served_by_turn = 1 WHERE agent_id = ? AND served_by_turn IS NULL').run(id);
    getDb().prepare("UPDATE work SET state = 'abandoned', closed_at = 1 WHERE kind = 'ask'").run();
  });
});
afterEach(() => { endCallSession('CA1', 'test'); pendingWakeups.clear(); activeRuns.clear(); vi.clearAllTimers(); vi.useRealTimers(); });

describe('an engine event during a call', () => {
  it('waits at the clock, and is served once when the call ends', async () => {
    event();
    callStarts();
    armOwedClock();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(turns).not.toHaveBeenCalled();
    expect(dueOf(MAIN).next).not.toBeNull();   // still work it holds, never lost
    endCallSession('CA1', 'stop');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(turns).toHaveBeenCalledTimes(1);
  });

  it('waits at the direct door and behind a turn of the call; the caller\'s next words are served at once', async () => {
    event();
    callStarts();
    expect(await getAgentRuntime().handleMessage(MAIN, '')).toBe('not-run');
    callerSays('what is on today?');
    // The event's own wake arrives while the caller's turn runs, and is queued behind it.
    turns.mockImplementationOnce(async () => {
      getDb().prepare("UPDATE work SET state = 'abandoned', closed_at = 1 WHERE kind = 'ask'").run();
      expect(await getAgentRuntime().handleMessage(MAIN, '')).toBe('queued');
    });
    expect(await getAgentRuntime().handleMessage(MAIN, '')).toBe('ran');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(turns).toHaveBeenCalledTimes(1);
  });

  it('a reminder that comes due is served on the call, before an older notice; the notice comes after the call', async () => {
    event();
    insertEngineEventIfAbsent({ id: 'oven', agentId: MAIN, content: '[SOURCE: SCHEDULER] [Reminder due] Take the bread out of the oven', sourceAgentId: null, originIntent: 'scheduler', work: null });
    getDb().prepare("UPDATE messages SET created_at = created_at - 60000 WHERE id = 'ev-1'").run();
    const served: string[] = [];
    turns.mockImplementation(async (id: string) => {
      const next = getPendingEngineEvent(id)!;
      served.push(next.id);
      getDb().prepare('UPDATE messages SET served_by_turn = 1 WHERE id = ?').run(next.id);
    });
    callStarts();
    armOwedClock();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(served).toEqual(['oven']);
    endCallSession('CA1', 'stop');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(served).toEqual(['oven', 'ev-1']);
  });

  it('is served at once with no call live (guard)', async () => {
    event();
    expect(await getAgentRuntime().handleMessage(MAIN, '')).toBe('ran');
    expect(turns).toHaveBeenCalledTimes(1);
  });
});
