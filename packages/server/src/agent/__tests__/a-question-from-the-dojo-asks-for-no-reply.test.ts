// The Dojo reads no answer to its own question, so the message does not ask for one; the agent is still woken to act.
// A question from another agent still says how to reply.
import { describe, it, expect, vi } from 'vitest';

const wake = vi.hoisted(() => vi.fn(async () => 'ran'));
vi.mock('../runtime.js', async (orig) => ({ ...(await orig<object>()), getAgentRuntime: () => ({ handleMessage: wake }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { MAIN, HELPER, scratchDojo } = await import('../tools/__tests__/scratch-dojo.js');
await scratchDojo('dojo-question');
const { getDb } = await import('../../db/connection.js');
const { deliverGateWake } = await import('../approval-decision.js');
const { deliverA2AMessage } = await import('../a2a-transport.js');

const newest = (): string => (getDb().prepare('SELECT content FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT 1').get(MAIN) as { content: string }).content;

describe('a question from the Dojo itself', () => {
  it('wakes the agent and says nobody reads a reply', async () => {
    expect(await deliverGateWake({ intent: 'QUESTION', payload: 'A helper wants to delete a folder. Decide it.', toAgent: MAIN, requiresResponse: true })).toBe(true);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(newest()).toContain('Nobody reads a reply on this thread');
    expect(newest()).not.toContain('Reply on this thread');
  });

  it('a helper\'s question still asks for the reply (guard)', async () => {
    await deliverA2AMessage({ intent: 'QUESTION', threadId: 'thread-of-the-helper', requiresResponse: true, payload: 'Which folder do you mean?', toAgent: MAIN, fromAgent: HELPER });
    expect(newest()).toContain('Reply on this thread');
  });
});
