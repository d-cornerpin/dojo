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
import { runMigrations } from '../../../../../db/migrations.js';
import { noteHandedCredentialValues } from '../../../../../credentials/secret-values.js';

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Healer', ?, 1, 'system')").run(HEALER, JSON.stringify({ exec_allow: ['*'], shell_allow: ['*'] }));
  db.prepare("INSERT INTO agents (id, name, permissions, spawn_depth, created_by) VALUES (?, 'Helper', ?, 1, 'system')").run(HELPER, JSON.stringify({ exec_allow: ['*'], shell_allow: ['*'] }));
  sent.length = 0;
});

const held = async (agentId = HEALER, script = 'rm ~/Documents/old-notes.txt') => {
  const state = initState({
    agentId, contextWindow: 200_000, isAutoRouted: false, configuredModelId: 'test',
    turnNumber: 1,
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
