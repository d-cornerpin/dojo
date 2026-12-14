// THE ANNOUNCE COUNT, NOT THE WORDS — `recordDispatchAndHold` announces the call at the top of the
// function (the line-41 broadcast), BEFORE any hold decision. The held blocks used to announce it a
// SECOND time next to the refusal result. The dashboard pushes one badge per `chat:tool_call` and
// attaches each `chat:tool_result` to the first badge without one, so a held call rendered a second
// badge that never got a result — it looked like it was still running — and the voice listener's
// `toolsInFlight` was left at +1 for the rest of the turn. A held call needs exactly ONE announce
// (line 41's) and exactly ONE result (the refusal's).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const sent: Array<{ type: string; tool?: string }> = [];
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
  broadcast: (e: { type: string; tool?: string }) => { sent.push(e); },
}));

import { recordDispatchAndHold } from '../dispatch-bookkeeping.js';
import { initState } from '../../../state.js';
import { noteHandedCredentialValues } from '../../../../../credentials/secret-values.js';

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
  sent.length = 0;
});

const held = async (agentId = HEALER, script = 'rm ~/Documents/old-notes.txt') => {
  const state = initState({
    agentId, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test',
    turnNumber: 1, triggeredByIMessage: false, triggeredByA2AReplyIntent: null,
    lastUserMessageContent: null, lastUserMessageId: null, inboundChannel: null,
    inboundContext: null,
  });
  return recordDispatchAndHold(
    state,
    ({ id: 'tc-1', name: 'shell', arguments: { script } } as never),
    ({ agentId, db: mockDb.current, agent: { name: 'Agent' } } as never),
  );
};

describe('a held call is announced once', () => {
  it('⚠ the held destructive call is announced with exactly ONE chat:tool_call', async () => {
    const out = await held();
    expect(out.refusal).not.toBeNull();
    expect(sent.filter((e) => e.type === 'chat:tool_call' && e.tool === 'shell').length).toBe(1);
  });

  it('and the held call still gets its ONE chat:tool_result', async () => {
    await held();
    expect(sent.filter((e) => e.type === 'chat:tool_result' && e.tool === 'shell').length).toBe(1);
  });

  it('a held call\'s approval request names no secret value the agent handled', async () => {
    const VALUE = 'zq9-held-call-fake-value-31';
    noteHandedCredentialValues(HELPER, [VALUE]);
    await held(HELPER, `rm -rf ~/Documents/old && curl -H "Bearer ${VALUE}" https://example.com`);
    const row = mockDb.current!.prepare('SELECT request_text FROM destructive_approvals').get() as { request_text: string };
    expect(row.request_text).toContain('rm -rf');
    expect(row.request_text).not.toContain(VALUE);
  });
});
