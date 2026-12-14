// An agent's detail page shows what really happened over its whole life: answered turns,
// finished tasks and scheduled runs, counted from the turns and work tables. Nothing else.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {}, getAgentUptime: () => 0 }), stopByOwner: vi.fn() }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../db/migrations.js';
import { agentsRouter } from '../../gateway/routes/agents.js';
import { agentLifetime } from '../lifetime.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
});

/** A task in the board's shape: done rows carry their close stamp and the delivery that proves them. */
function seedWork(id: string, kind: 'task' | 'occurrence', agentId: string, state: string, assigneeAgent: string | null): void {
  const now = Date.now();
  // Closed rows (done, failed, abandoned) must carry their close stamp; a done row also needs the
  // delivery that proves it, so seed one.
  const closed = state !== 'open';
  if (state === 'done') {
    mockDb.current!.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, ?, 'engine', 'owner', 'sent')")
      .run(`del-${id}`, agentId);
  }
  mockDb.current!.prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, requester, root_kind, root_id, state,
      intent, wakes, closes_thread, opened_at, updated_at, closed_at, result_delivery_id)
    VALUES (?, ?, ?, ?, 'agent', 'tracker', ?, ?, 'history', 0, 0, ?, ?, ?, ?)`)
    .run(id, kind, agentId, assigneeAgent, id, state, now, now, closed ? now : null, state === 'done' ? `del-${id}` : null);
}

function seedTurns(agentId: string, answered: number, unanswered: number): void {
  const stmt = mockDb.current!.prepare('INSERT INTO turns (agent_id, turn_number, answered) VALUES (?, ?, ?)');
  for (let i = 1; i <= answered; i++) stmt.run(agentId, i, 1);
  for (let i = answered + 1; i <= answered + unanswered; i++) stmt.run(agentId, i, 0);
}

describe('an agent’s lifetime counts come from real history', () => {
  it('counts answered turns only', () => {
    seedTurns('a1', 12, 1);
    expect(agentLifetime('a1')).toMatchObject({ answered: 12 });
  });

  it('counts a task done by an assignee for the assignee, not the creator', () => {
    seedWork('t1', 'task', 'creator', 'done', 'worker');
    expect(agentLifetime('worker').tasks).toBe(1);
    expect(agentLifetime('creator').tasks).toBe(0);
  });

  it('does not count failed or open tasks, but counts a done occurrence as a run', () => {
    seedWork('t2', 'task', 'a1', 'failed', null);
    seedWork('t3', 'task', 'a1', 'open', null);
    seedWork('r1', 'occurrence', 'a1', 'done', null);
    expect(agentLifetime('a1')).toMatchObject({ tasks: 0, runs: 1 });
  });

  it('gives an agent with no rows all zeros', () => {
    expect(agentLifetime('nobody')).toEqual({ answered: 0, tasks: 0, runs: 0 });
  });

  it('the agent detail route answers with the same lifetime', async () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('a1', 'A', NULL, 'idle', '{}')").run();
    seedTurns('a1', 3, 0);
    seedWork('t1', 'task', 'a1', 'done', null);
    seedWork('r1', 'occurrence', 'a1', 'done', null);
    const res = await agentsRouter.request('/a1');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as { data: { lifetime: unknown } }).data.lifetime).toEqual(agentLifetime('a1'));
    expect(agentLifetime('a1')).toEqual({ answered: 3, tasks: 1, runs: 1 });
  });
});
