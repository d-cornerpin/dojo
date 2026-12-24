// create_agent_group with the name of a squad that exists says that it exists and that nothing changed, with its id;
// it never answers "created" for a description it did not save.
import { it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../__tests__/helpers/agent-requests.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

import { runMigrations } from '../../../db/migrations.js';
import { agentsHandlers } from '../cat/agents.js';
import { createGroup } from '../../groups.js';
import { freshAgentsDb, testDb, ASKER } from '../../__tests__/helpers/agent-requests.js';

beforeEach(() => freshAgentsDb(runMigrations));

it('a squad that exists is named with its id and left unchanged', async () => {
  const { id } = createGroup('Crew', 'the first words', ASKER);
  const out = await agentsHandlers['create_agent_group']!({ agentId: ASKER, args: { name: ' Crew ', description: 'other words' } } as never);
  expect(out.content).toContain(`already exists (ID: ${id})`);
  expect(testDb().prepare('SELECT description FROM agent_groups WHERE id = ?').get(id)).toEqual({ description: 'the first words' });
});
