// A helper's answer to a question about its open job is word on how it is going: it reaches the agent that gave the
// job and hands nothing in. It settles only a piece the question itself opened; the job's result settles the rest.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran', isRunning: () => false }) }));

import { runMigrations } from '../../db/migrations.js';
import { deliverA2AMessage, sweepExpiredJoins } from '../a2a-transport.js';
import { sendToAgent } from '../tools/cat/agents.js';
import { engineHandIn } from '../../work/done/hand-in.js';
import { openDelegationJoin, askIdForMessage, claimAsk } from '../../work/store.js';
import { insertMessage } from '../../memory/message-store.js';
import { freshAgentsDb, testDb, askerDelegates, pieceState, ASKER, ASKER2, HELPER } from './helpers/agent-requests.js';

const THREAD = 'thread-job-two';
const say = (from: string, to: string, intent: 'QUESTION' | 'ANSWER' | 'COMPLETE', payload: string) =>
  sendToAgent(from, { agent: to, intent, payload, threadId: THREAD, requiresResponse: intent === 'QUESTION' });
const task = () => testDb().prepare("SELECT id, state FROM work WHERE a2a_thread_id = ?").get(THREAD) as { id: string; state: string };
const lookAgain = async (): Promise<void> => {
  testDb().prepare('UPDATE work SET ttl_at = 1 WHERE ttl_at IS NOT NULL').run();
  await sweepExpiredJoins();
};

let ask: string;
beforeEach(async () => {
  freshAgentsDb(runMigrations);
  ask = await askerDelegates('ASSIGN', THREAD);
  await say(ASKER, HELPER, 'QUESTION', 'How far are you?');
});

describe("a helper's progress answer does not finish its job", () => {
  it('leaves the task and the request open, wakes the asker, and the result then finishes both', async () => {
    const r = await say(HELPER, ASKER, 'ANSWER', 'Two of the five vendors are compared, the rest this afternoon.');
    expect(r.content).toContain('still open');
    await lookAgain();
    expect(task().state).not.toBe('handed_in');
    expect(pieceState(ask)).toBe('open');
    expect(testDb().prepare("SELECT a2a_requires_response AS wakes FROM messages WHERE agent_id = ? AND a2a_intent = 'ANSWER'").get(ASKER))
      .toEqual({ wakes: 1 });
    await say(HELPER, ASKER, 'COMPLETE', 'All five vendors are compared; the second one is cheapest.');
    expect(task().state).toBe('handed_in');
    expect(pieceState(ask)).toBe('done');
  });

  it('a second answer is the result', async () => {
    await say(HELPER, ASKER, 'ANSWER', 'Two of the five vendors are compared.');
    await say(HELPER, ASKER, 'ANSWER', 'All five are compared; the second one is cheapest.');
    expect(task().state).toBe('handed_in');
    expect(pieceState(ask)).toBe('done');
  });

  it('does not stand in for the last words of a job handed in afterwards', async () => {
    await say(HELPER, ASKER, 'ANSWER', 'Two of the five vendors are compared.');
    engineHandIn(task().id, 'the vendor list is gone', { outcome: 'cant_be_done' });
    await vi.waitFor(() => expect(pieceState(ask)).toBe('failed'));
  });

  // The piece is opened as the asker's turn ends, so a quick answer can arrive before it.
  it.each(['before', 'after'])('answers a question whose own piece opened %s the answer, and the job stays open', async (opened) => {
    // A job given outside a person's request: the owner's "how far are you?" opens the only piece.
    const thread = 'thread-job-four';
    await deliverA2AMessage({ intent: 'ASSIGN', threadId: thread, requiresResponse: true, payload: 'the weekly figures', toAgent: HELPER, fromAgent: ASKER2 });
    const ownerAsks = () => {
      insertMessage({ id: 'how-far', agentId: ASKER2, role: 'user', content: 'how is it going?', lane: 'owner', channel: 'dashboard', senderId: 'owner' });
      const asked = askIdForMessage('how-far');
      claimAsk(asked, ASKER2);
      return asked;
    };
    const open = (parent: string) => openDelegationJoin({
      parentWorkId: parent, agentId: ASKER2, replyConversationId: null, ttlAt: Date.now() + 60 * 60_000,
      threads: [{ threadId: thread, assigneeAgent: HELPER, intent: 'QUESTION', hopCount: 0 }],
    });
    const asked = ownerAsks();
    await sendToAgent(ASKER2, { agent: HELPER, intent: 'QUESTION', payload: 'How far are you?', threadId: thread, requiresResponse: true });
    if (opened === 'before') open(asked);
    await sendToAgent(HELPER, { agent: ASKER2, intent: 'ANSWER', payload: 'Half of the figures are in.', threadId: thread, requiresResponse: false });
    if (opened === 'after') { open(asked); await lookAgain(); }
    expect(pieceState(asked)).toBe('done');
    expect(testDb().prepare("SELECT state FROM work WHERE kind = 'task' AND agent_id = ? AND a2a_thread_id = ?").get(HELPER, thread))
      .not.toEqual({ state: 'handed_in' });
  });

  it('records a hand-off it declares', async () => {
    const passed = await sendToAgent(HELPER, { agent: ASKER2, intent: 'ASSIGN', payload: 'compare the vendors', threadId: 'thread-passed-on', requiresResponse: true });
    expect(passed.isError, passed.content).toBe(false);
    const r = await sendToAgent(HELPER, {
      agent: ASKER, intent: 'ANSWER', payload: 'Another helper is doing it.', threadId: THREAD, requiresResponse: false, handsOffThread: 'thread-passed-on',
    });
    expect(r.content).toContain('hand-off recorded');
  });
});
