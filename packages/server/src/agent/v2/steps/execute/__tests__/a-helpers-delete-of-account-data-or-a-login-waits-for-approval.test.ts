// A helper's delete through mail, Drive, OneDrive, calendar or credential_delete is a held call; the main agent's
// same call runs, and so does a helper's kill_agent (ending an agent keeps its records). Driven through the dispatcher's gate step.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const PRIMARY = 'primary-agent';
const HELPER = 'helper-agent';

vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));
vi.mock('../../../../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../../../../config/platform.js')>()),
  isPrimaryAgent: (id: string) => id === PRIMARY,
  isHealerAgent: () => false,
  getPrimaryAgentId: () => PRIMARY,
  getPrimaryAgentName: () => 'Main',
}));
vi.mock('../../../../../gateway/ws.js', async (orig) => ({ ...(await orig<typeof import('../../../../../gateway/ws.js')>()), broadcast: () => {} }));
vi.mock('../../../../approval-decision.js', async (orig) => ({ ...(await orig<typeof import('../../../../approval-decision.js')>()), deliverGateWake: async () => true }));

import { recordDispatchAndHold } from '../dispatch-bookkeeping.js';
import { initState } from '../../../state.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE destructive_approvals (
      token TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tool_name TEXT, signature TEXT NOT NULL,
      request_text TEXT, args_json TEXT, root_kind TEXT, root_id TEXT, task_id TEXT,
      turn_number INTEGER, status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at TEXT,
      wake_delivered INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, permissions TEXT, spawn_depth INTEGER, created_by TEXT, status TEXT, tools_policy TEXT, group_id TEXT, classification TEXT, task_id TEXT);
    CREATE TABLE work (agent_id TEXT, kind TEXT, a2a_thread_id TEXT);
  `);
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Helper', '{}', 1, ?)").run(HELPER, PRIMARY);
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Main', '{}', 0, 'system')").run(PRIMARY);
  mockDb.current = db;
});

const dispatch = (agentId: string, name: string, args: Record<string, unknown>) => recordDispatchAndHold(
  initState({
    agentId, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test', turnNumber: 1,
    triggeredByIMessage: false, triggeredByA2AReplyIntent: null, lastUserMessageContent: null,
    lastUserMessageId: null, inboundChannel: null, inboundContext: null,
  }),
  ({ id: 'tc-1', name, arguments: args } as never),
  ({ agentId, db: mockDb.current, agent: { name: 'Agent' } } as never),
);

const DELETES: Array<[string, Record<string, unknown>]> = [
  ['outlook_delete', { message_id: 'm-1' }],
  ['user_outlook_delete', { message_id: 'm-1' }],
  ['drive_delete', { file_id: 'f-1' }],
  ['user_drive_delete', { file_id: 'f-1' }],
  ['onedrive_delete', { file_id: 'i-1' }],
  ['calendar_delete', { event_id: 'e-1' }],
  ['calendar_delete_ms', { event_id: 'e-1' }],
  ['credential_delete', { service_name: 'example', confirm: true }],
];

describe("a helper's delete of account data or a login waits for approval", () => {
  it.each(DELETES)('%s by a helper is held and files one approval request', async (name, args) => {
    const out = await dispatch(HELPER, name, args);
    expect(out.refusal?.content).toMatch(/HELD by engine/);
    expect(mockDb.current!.prepare('SELECT tool_name FROM destructive_approvals').all()).toEqual([{ tool_name: name }]);
  });

  it('kill_agent by a helper is not held: ending an agent destroys no data', async () => {
    expect((await dispatch(HELPER, 'kill_agent', { agent_id: 'some-helper' })).refusal).toBeNull();
    expect(mockDb.current!.prepare('SELECT COUNT(*) AS n FROM destructive_approvals').get()).toEqual({ n: 0 });
  });

  it('the main agent is never held for the same deletes', async () => {
    for (const [name, args] of DELETES) {
      expect((await dispatch(PRIMARY, name, args)).refusal).toBeNull();
    }
    expect(mockDb.current!.prepare('SELECT COUNT(*) AS n FROM destructive_approvals').get()).toEqual({ n: 0 });
  });
});
