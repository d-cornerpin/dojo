// The owner changes the daily spending limit with a sentence: the primary's `set_daily_limit` sets or removes it
// through the one function the Settings route uses, and answers with the last day's spend. Scratch home, made-up amounts.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// The release the limit change asks for: watched here, and it must not go looking for parked agents.
const released = vi.hoisted(() => vi.fn(async () => [] as string[]));
vi.mock('../../v2/honest-stop-lock.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), releaseClearedBudgetStops: released }));

const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { getDb } = await import('../../../db/connection.js');
const { toolResultOf } = await import('../../tool-outcome.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { computeTurnAddress } = await import('../../v2/turn-address.js');
const { resolveServedWork } = await import('../../v2/stale-work-ids.js');

const { run, text } = await scratchDojo('daily-limit-sentence');

/** The daily limit row, or undefined when there is no limit. */
const limitRow = () => (getDb().prepare("SELECT limit_usd FROM budgets WHERE id = 'global_daily'").get() as { limit_usd: number } | undefined)?.limit_usd;
/** Put a limit on the Dojo first, so a case has something to change or leave alone. */
const setLimit = (limit: number) => run(MAIN, 'set_daily_limit', { limit_usd: limit });
/** Seed a routine task of MAIN that exists for one of the owner's own messages, and return its id. */
const ownerRoutine = (): string => {
  const at = Date.now();
  getDb().prepare(
    `INSERT INTO messages (id, agent_id, conversation_id, lane, role, content, channel, source_agent_id, authorized, inbound_meta, sent_at, created_at)
     VALUES ('m-limit-routine-ask', ?, 'conv-owner', 'owner', 'user', 'Reset my limit to twenty every month', 'dashboard', NULL, 1, ?, ?, ?)`,
  ).run(MAIN, JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }), at, at);
  getDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, goal, opened_at, updated_at, source_message_id)
     VALUES ('task-limit-routine', 'task', ?, 'owner', 'tracker', 'task-limit-routine', 'claimed', 'task', 1, 0, 'Reset the limit', 'The owner asked for this every month', ?, ?, 'm-limit-routine-ask')`,
  ).run(MAIN, at, at);
  return 'task-limit-routine';
};

describe('the owner sets the daily limit by a sentence', () => {
  it('a number above 0 sets the limit and releases the stop the old limit held', async () => {
    const answer = await text(MAIN, 'set_daily_limit', { limit_usd: 20 });
    expect(limitRow()).toBe(20);
    expect(answer.startsWith('Daily limit set to $20.00. Spent in the last 24 hours:')).toBe(true);
    expect(released).toHaveBeenCalled();
  });

  it('0 removes the limit', async () => {
    await setLimit(20);
    const answer = await text(MAIN, 'set_daily_limit', { limit_usd: 0 });
    expect(limitRow()).toBeUndefined();
    expect(answer.startsWith('Daily limit removed.')).toBe(true);
  });

  it('a negative limit is refused and leaves the row alone', async () => {
    await setLimit(20);
    const answer = await text(MAIN, 'set_daily_limit', { limit_usd: -5 });
    expect(answer).toBe('Error: limit_usd must be a number above 0, or 0 to remove the limit. Nothing was changed.');
    expect(limitRow()).toBe(20);
  });

  it('a helper is refused and leaves the limit alone', async () => {
    await setLimit(20);
    // Row 9 (the primary-only gate) refuses with no error code, so the proof is its own sentence.
    const refused = toolResultOf(await run(HELPER, 'set_daily_limit', { limit_usd: 5 }));
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('set_daily_limit is an owner-facing control reserved for the primary agent');
    expect(limitRow()).toBe(20);
  });

  it('a turn that answers an approved contact is refused and leaves the limit alone', async () => {
    await setLimit(20);
    const ctx = openTurnContext(MAIN);
    ctx.address = computeTurnAddress({
      counterparty: { kind: 'user', name: 'the neighbour', relation: 'known_contact', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false },
      isEngineTurn: false, isNotificationTurn: false, inboundChannel: 'imessage', inboundContext: null, autoRoutes: true,
    });
    const refused = toolResultOf(await run(MAIN, 'set_daily_limit', { limit_usd: 5 }));
    endTurnContext(MAIN);
    expect(refused.content).toContain("Only the owner's own words change the Dojo itself");
    expect(limitRow()).toBe(20);
  });

  it('a turn answering the owner sets the limit', async () => {
    await setLimit(30);
    const ctx = openTurnContext(MAIN);
    ctx.address = computeTurnAddress({
      counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false },
      isEngineTurn: false, isNotificationTurn: false, inboundChannel: 'imessage', inboundContext: null, autoRoutes: true,
    });
    await run(MAIN, 'set_daily_limit', { limit_usd: 20 });
    endTurnContext(MAIN);
    expect(limitRow()).toBe(20);
  });

  it('an engine turn serving a routine the owner asked for sets the limit', async () => {
    await setLimit(30);
    const taskId = ownerRoutine();
    const ctx = openTurnContext(MAIN);
    ctx.address = computeTurnAddress({
      counterparty: { kind: 'user', name: 'the owner', relation: 'owner', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false },
      isEngineTurn: true, isNotificationTurn: false, inboundChannel: null, inboundContext: null, autoRoutes: true,
    });
    ctx.servedWork = resolveServedWork(taskId, null);
    await run(MAIN, 'set_daily_limit', { limit_usd: 20 });
    endTurnContext(MAIN);
    expect(limitRow()).toBe(20);
  });
});
