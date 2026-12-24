// Deleting a squad with its members ends no ronin, so the squad task a ronin is working on stays open; a task no
// living agent holds is handed in as can't be done.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }), stopAgent: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { agentsHandlers } from '../cat/agents.js';
import { createGroup } from '../../groups.js';
import { freshAgentsDb, testDb, ASKER, HELPER } from '../../__tests__/helpers/agent-requests.js';

const task = (id: string, holder: string | null, squad: string): void => {
  testDb().prepare(`INSERT INTO work (id, kind, agent_id, assignee_agent, assigned_to_group, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
    VALUES (?, 'task', ?, ?, ?, 'agent', 'tracker', ?, 'claimed', 'ASSIGN', 0, 0, ?, ?, ?)`).run(id, holder ?? ASKER, holder, squad, id, id, Date.now(), Date.now());
};
const state = (id: string): string => (testDb().prepare('SELECT state FROM work WHERE id = ?').get(id) as { state: string }).state;

beforeEach(() => freshAgentsDb(runMigrations));

describe("deleting a squad leaves a living member's task", () => {
  it("the ronin's task goes on, and the task nobody holds is handed in", async () => {
    const squad = createGroup('Crew', null, ASKER).id;
    testDb().prepare("UPDATE agents SET group_id = ?, classification = 'ronin' WHERE id = ?").run(squad, HELPER);
    task('task-ronin', HELPER, squad);
    task('task-unheld', null, squad);
    const out = await agentsHandlers['delete_group']!({ agentId: ASKER, args: { group_id: squad, terminate_members: true } } as never);
    expect(out.isError).toBe(false);
    expect([state('task-ronin'), state('task-unheld')]).toEqual(['claimed', 'handed_in']);
  });
});
