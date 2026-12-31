// The note an agent reads after a reset names only tools every agent has at hand, and says how to load the others.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../../vault/archive.js', () => ({ archiveAgentConversation: () => null }));

import { runMigrations } from '../../db/migrations.js';
import { resetSession } from '../reset-session.js';
import { DEFAULT_ALWAYS_LOADED_TOOLS } from '../../tools/tool-docs.js';
import { getAllToolDefinitions } from '../tools/definitions.js';
import { freshAgentsDb, testDb, HELPER } from './helpers/agent-requests.js';
import { ownerAsks, stretch } from './helpers/long-job.js';

beforeEach(() => { freshAgentsDb(runMigrations); });

describe('the note after a reset, for an agent with a job in hand', () => {
  it('names no tool that is not loaded for every agent', async () => {
    await ownerAsks('m-1');
    await stretch('parks');
    await resetSession(HELPER, { callerAgentId: null, ownerRequested: true });
    const { content } = testDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '[System: Your session was just reset%'")
      .get(HELPER) as { content: string };
    for (const part of ['vault', 'assigned tasks', 'saved technique', 'load_tool_docs']) expect(content).toContain(part);
    const named = getAllToolDefinitions().map((t) => t.name).filter((n) => new RegExp(`\\b${n}\\b`).test(content));
    expect(named.filter((n) => !DEFAULT_ALWAYS_LOADED_TOOLS.includes(n))).toEqual([]);
  });
});
