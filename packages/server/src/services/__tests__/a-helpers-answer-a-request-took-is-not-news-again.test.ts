// A helper's final words that the engine took as a piece of this agent's own request reach the agent through that
// request, so a look does not list them as news. A final reply nobody was woken for, on no such piece, still is.
import { describe, it, expect } from 'vitest';

const { scratchDojo, MAIN, HELPER } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('look-join');
const { getDb } = await import('../../db/connection.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { changesSince } = await import('../look/changes.js');

const FRESH = { msgSeq: 0, vaultAt: '9999', vaultId: '', calendarKeys: null, workClosedAt: Date.now(), workId: '', contactAt: '9999', contactId: '' };

const answer = (thread: string, content: string): void => {
  const { id } = insertMessage({ agentId: MAIN, role: 'user', content, sourceAgentId: HELPER, a2aThreadId: thread, a2aIntent: 'DELIVERABLE' });
  getDb().prepare('UPDATE messages SET a2a_requires_response = 0 WHERE id = ?').run(id);
};
const work = (id: string, root: string, rootId: string, parent: string | null, remaining: number | null): void => {
  getDb().prepare(
    `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, parent_id, remaining_children, state, intent,
                       wakes, closes_thread, title, opened_at, updated_at, provenance)
     VALUES (?, 'task', ?, 'owner', ?, ?, ?, ?, 'open', 'ask', 1, 0, 'plumbers', ?, ?, 'live')`,
  ).run(id, MAIN, root, rootId, parent, remaining, Date.now(), Date.now());
};

describe('what a look lists of a helper\'s answer', () => {
  it('leaves out the one a request of the agent took, and keeps one nothing took', async () => {
    work('request', 'ask', 'the-owners-message', null, 0);
    work('piece', 'a2a_thread', 'thread-of-the-piece', 'request', null);
    answer('thread-of-the-piece', 'Three plumbers found');
    answer('thread-of-no-piece', 'The backup finished');

    const lines = (await changesSince(FRESH)).changes.map((c) => c.line).join('\n');

    expect(lines).toContain('The backup finished');
    expect(lines).not.toContain('Three plumbers found');
  });
});
