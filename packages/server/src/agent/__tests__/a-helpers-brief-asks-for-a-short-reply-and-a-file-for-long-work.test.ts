// A new helper's job tells it to keep its final reply short and to put a long result in an attached file whose
// path the reply gives: with the default brief and with the maker's own first message. A first message or a
// system prompt that already says how to finish is left as written.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));
vi.mock('../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => {}, isRunning: () => false }), stopAgent: () => {},
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));

import { runMigrations } from '../../db/migrations.js';
import { executeTool, toolResultOf } from '../tools/index.js';

const db = (): Database.Database => mockDb.current!;
const SHORT = 'Keep the send_to_agent reply short: the result, what you checked, and anything left undone, never a story of how you worked.';
const FILE = 'write it to a file and attach it with attach_paths=["<its path>"]; the reply then gives the file\'s full path and says in a few lines what it holds.';

/** The job a helper spawned with these arguments is given: the content of its one ASSIGN. */
async function jobOf(args: Record<string, unknown>): Promise<string> {
  const r = toolResultOf(await executeTool('main', {
    id: 'tc-spawn', name: 'spawn_agent', arguments: { name: 'Helper', system_prompt: 'Write the report.', timeout_minutes: 10, ...args },
  }));
  expect(r.isError, r.content).toBeFalsy();
  const assigns = db().prepare(
    "SELECT m.content FROM messages m JOIN agents a ON a.id = m.agent_id WHERE a.name = 'Helper' AND m.a2a_intent = 'ASSIGN'",
  ).all() as Array<{ content: string }>;
  expect(assigns).toHaveLength(1);
  return assigns[0].content;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m', 'cloud', 'M', 'm', '["chat","tools"]', 128000, 1)`).run();
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('main', 'Main', 'm', 'idle', '{}')").run();
});

describe("a helper's brief asks for a short reply and a file for long work", () => {
  it('the default brief: the rule is its own step, right after the step that names the reply', async () => {
    const job = await jobOf({});
    expect(job).toContain(`payload=<your result>). That reply hands your task in. If it cannot be done, send intent="FAIL" with the reason instead.\n4. ${SHORT}`);
    expect(job).toContain(FILE);
    expect(job).toContain('5. After that reply, you MUST call the complete_task tool');
    expect(job).not.toContain('full result');
  });

  it("the maker's own first message: the rule follows it, before the last sentence", async () => {
    const job = await jobOf({ initial_message: 'Compare the three quotes and tell me the cheapest.' });
    expect(job).toContain('Compare the three quotes and tell me the cheapest.');
    expect(job).toContain(`carrying your result (that hands your task in), then call complete_task with status="complete" and a summary. ${SHORT}`);
    expect(job).toContain(`${FILE} Do NOT just stop responding.`);
    expect(job).not.toContain('full result');
    expect(job).not.toContain('Keep that reply short');
  });

  it('a first message that already names complete_task is left as written', async () => {
    const own = 'Compare the three quotes. When done, call complete_task with the cheapest one.';
    const job = await jobOf({ initial_message: own });
    expect(job).toContain(own);
    expect(job).not.toContain('Keep the send_to_agent reply short');
  });

  it('a system prompt that already says how to finish gets no default steps', async () => {
    const job = await jobOf({ system_prompt: 'Write the report, then call complete_task.' });
    expect(job).toContain('Begin working immediately.');
    expect(job).not.toContain('Keep the send_to_agent reply short');
  });
});
