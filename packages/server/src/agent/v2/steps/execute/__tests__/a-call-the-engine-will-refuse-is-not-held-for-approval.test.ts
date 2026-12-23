// A call the engine's door will refuse before it runs (here: malformed JSON args) is not held for
// approval either: `holdKindFor` asks the door's own `firstRefusal`, so the one-shot approval is
// never spent on a call that could not run. The same call without the malformed args is still held.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const PRIMARY = 'primary-agent';
const HEALER = 'healer-agent';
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
  isHealerAgent: (id: string) => id === HEALER,
  getPrimaryAgentId: () => PRIMARY,
}));
vi.mock('../../../../../gateway/ws.js', async (orig) => ({
  ...(await orig<typeof import('../../../../../gateway/ws.js')>()),
  broadcast: () => {},
}));

import { recordDispatchAndHold } from '../dispatch-bookkeeping.js';
import { initState } from '../../../state.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE healer_proposals (
      id TEXT PRIMARY KEY, category TEXT, severity TEXT, title TEXT, description TEXT,
      proposed_fix TEXT, status TEXT, agent_id TEXT, evidence_json TEXT, urgency TEXT,
      surface TEXT, notified_at TEXT, approval_token TEXT, approval_signature TEXT,
      approval_args_json TEXT, applied_at TEXT, resolved_at TEXT, user_note TEXT, created_at TEXT
    );
    CREATE TABLE destructive_approvals (
      token TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tool_name TEXT, signature TEXT NOT NULL,
      request_text TEXT, args_json TEXT, root_kind TEXT, root_id TEXT, task_id TEXT,
      turn_number INTEGER, status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at TEXT,
      wake_delivered INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, permissions TEXT, spawn_depth INTEGER, created_by TEXT, status TEXT, tools_policy TEXT, group_id TEXT, classification TEXT, task_id TEXT);
    CREATE TABLE work (agent_id TEXT, kind TEXT, a2a_thread_id TEXT);
    CREATE TABLE healer_diagnostics (id TEXT PRIMARY KEY, critical_count INTEGER, created_at TEXT);
  `);
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Healer', ?, 1, 'system')").run(HEALER, JSON.stringify({ exec_allow: ['*'], shell_allow: ['*'] }));
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Helper', ?, 1, 'system')").run(HELPER, JSON.stringify({ exec_allow: ['*'], shell_allow: ['*'] }));
  mockDb.current = db;
});

const call = async (agentId: string, args: Record<string, unknown>) => {
  const state = initState({
    agentId, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null,
    inboundContext: null,
  });
  return recordDispatchAndHold(
    state,
    ({ id: 'tc-1', name: 'shell', arguments: args } as never),
    ({ agentId, db: mockDb.current, agent: { name: 'Agent' } } as never),
  );
};

describe('a call the engine will refuse is not held for approval', () => {
  it('a helper call with malformed JSON args gets no refusal from the hold: the door answers it', async () => {
    const out = await call(HELPER, { script: 'rm ~/Documents/old-notes.txt', __malformed_args: '{bad' });
    expect(out.refusal).toBeNull();
    expect(mockDb.current!.prepare('SELECT COUNT(*) AS n FROM destructive_approvals').get()).toEqual({ n: 0 });
  });

  it('the same call without the malformed args is still held, with one approval row', async () => {
    const out = await call(HELPER, { script: 'rm ~/Documents/old-notes.txt' });
    expect(out.refusal).not.toBeNull();
    expect(mockDb.current!.prepare('SELECT COUNT(*) AS n FROM destructive_approvals').get()).toEqual({ n: 1 });
  });
});
