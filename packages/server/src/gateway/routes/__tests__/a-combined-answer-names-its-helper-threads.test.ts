// A COMBINED ANSWER NAMES ITS HELPER THREADS.
//
// The main agent's combined answer is written from helper pieces that each live in
// their own A2A thread. The route must answer, per answer message id, which thread
// ids that answer's request fanned out into, so the dashboard can link to the
// helpers' own words.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-answer-threads', 'dojo.db'),
  };
});
vi.mock('../../ws.js', () => ({
  broadcast: vi.fn(),
  stampPersistedRow: (e: unknown) => e,
}));

import { runMigrations } from '../../../db/migrations.js';
import { interAgentRouter } from '../interagent.js';

const NOW = 1770000000000; // satisfies the work opened_at CHECK (> 1600000000000)

// One settled request-and-pieces chain: a delivery, optionally a turn row naming the
// answer message, a done ask work row pointing at the delivery, and one piece work row
// per helper thread (root_kind 'a2a_thread', parent_id = the ask).
function seedChain(opts: {
  agentId: string;
  askId: string;
  deliveryId: string;
  turnNumber: number | null;
  answerMessageId: string | null;
  threadIds: string[];
}) {
  const db = mockDb.current!;
  db.prepare('INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, outcome) VALUES (?, ?, ?, ?, ?, ?)')
    .run(opts.deliveryId, opts.agentId, opts.turnNumber, 'a2a', 'none', 'delivered');
  if (opts.turnNumber !== null) {
    db.prepare('INSERT INTO turns (agent_id, turn_number, answered, answer_message_id) VALUES (?, ?, ?, ?)')
      .run(opts.agentId, opts.turnNumber, opts.answerMessageId ? 1 : 0, opts.answerMessageId);
  }
  if (opts.answerMessageId) {
    db.prepare('INSERT INTO messages (id, agent_id, lane, role, content) VALUES (?, ?, ?, ?, ?)')
      .run(opts.answerMessageId, opts.agentId, 'owner', 'assistant', 'combined answer');
  }
  db.prepare(`
    INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state,
                      result_delivery_id, intent, wakes, closes_thread, opened_at, closed_at, updated_at)
    VALUES (?, 'ask', NULL, ?, 'owner', 'legacy', ?, 'done', ?, 'test', 0, 0, ?, ?, ?)
  `).run(opts.askId, opts.agentId, opts.askId, opts.deliveryId, NOW, NOW, NOW);
  const addPiece = db.prepare(`
    INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state,
                      result_delivery_id, intent, wakes, closes_thread, opened_at, closed_at, updated_at)
    VALUES (?, 'task', ?, ?, 'owner', 'a2a_thread', ?, 'open',
            NULL, 'test', 0, 0, ?, NULL, ?)
  `);
  for (const threadId of opts.threadIds) {
    addPiece.run(`${opts.askId}:${threadId}`, opts.askId, opts.agentId, threadId, NOW, NOW);
  }
}

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
  const add = mockDb.current.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)');
  add.run('main', 'Main', 'idle');
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a combined answer names its helper threads', () => {
  it('maps the answer message id to both helper thread ids', async () => {
    seedChain({ agentId: 'main', askId: 'w1', deliveryId: 'd1', turnNumber: 7, answerMessageId: 'm1', threadIds: ['th-1', 'th-2'] });
    const res = await interAgentRouter.request('/main/answer-threads');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: Array<{ messageId: string; threadIds: string[] }> };
    expect(body.ok).toBe(true);
    expect(body.data).toEqual([{ messageId: 'm1', threadIds: ['th-1', 'th-2'] }]);
  });

  it('drops a request whose delivery has no turn number', async () => {
    seedChain({ agentId: 'main', askId: 'w1', deliveryId: 'd1', turnNumber: null, answerMessageId: null, threadIds: ['th-1', 'th-2'] });
    const res = await interAgentRouter.request('/main/answer-threads');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.data).toEqual([]);
  });

  it('does not return another agent request', async () => {
    mockDb.current!.prepare('INSERT INTO agents (id, name, status) VALUES (?, ?, ?)').run('other', 'Other', 'idle');
    seedChain({ agentId: 'main', askId: 'w1', deliveryId: 'd1', turnNumber: 7, answerMessageId: 'm1', threadIds: ['th-1', 'th-2'] });
    seedChain({ agentId: 'other', askId: 'w2', deliveryId: 'd2', turnNumber: 3, answerMessageId: 'm2', threadIds: ['th-9'] });
    const res = await interAgentRouter.request('/main/answer-threads');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: Array<{ messageId: string; threadIds: string[] }> };
    expect(body.data).toEqual([{ messageId: 'm1', threadIds: ['th-1', 'th-2'] }]);
  });

  it('answers an unknown agent with the JSON not-found body', async () => {
    const res = await interAgentRouter.request('/ghost/answer-threads');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'Agent not found' });
  });

  it('leaves out a turn with no answer message id', async () => {
    seedChain({ agentId: 'main', askId: 'w1', deliveryId: 'd1', turnNumber: 9, answerMessageId: null, threadIds: ['th-1'] });
    const res = await interAgentRouter.request('/main/answer-threads');
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.data).toEqual([]);
  });
});
