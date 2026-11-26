// A Healer change held for the owner and approved after a restart is run by the Dojo itself, once, with the exact
// stored call: the proposal is marked applied, the Healer is told the result without a wake, and no cycle re-wakes it.
// A run that fails is marked failed and wakes the Healer.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
const { ran, notices, fails } = vi.hoisted(() => ({ ran: [] as Array<{ name: string; arguments: unknown }>, notices: [] as Array<{ requiresResponse: boolean; payload: string }>, fails: { now: false } }));
vi.mock('../../../agent/tools/index.js', () => ({
  executeTool: async (_agent: string, tc: { id: string; name: string; arguments: unknown }) => {
    ran.push({ name: tc.name, arguments: tc.arguments });
    if (fails.now) return { kind: 'failed', reason: 'error', result: { toolCallId: tc.id, name: tc.name, content: 'rm: permission denied', isError: true } };
    return { kind: 'applied', value: { toolCallId: tc.id, name: tc.name, content: 'removed', isError: false } };
  },
}));
vi.mock('../../../agent/a2a-notice.js', () => ({ deliverA2ANotice: async (e: { requiresResponse: boolean; payload: string }) => { notices.push(e); return { delivered: true }; } }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => {}) }) }));

import { runMigrations } from '../../../db/migrations.js';
import { healerRouter } from '../healer.js';
import { approvedProposals } from '../../../healer/healer-agent.js';

const SIG = 'exec:{"argv":["rm","-rf","/tmp/build-XXXX"]}';
const HELD = { argv: ['rm', '-rf', '/tmp/build-1234'] };
const approve = () => healerRouter.request('/proposals/p-1', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve' }),
});
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  ran.length = 0;
  fails.now = false;
  notices.length = 0;
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  mockDb.current.prepare(`INSERT INTO healer_proposals (id, category, severity, title, description, proposed_fix, status, agent_id,
      approval_token, approval_signature, approval_args_json)
    VALUES ('p-1', 'destructive_action', 'warning', 'A cleanup change is waiting for your OK', 'd', 'Delete /tmp/build-1234', 'pending', 'healer', 'tok-1', ?, ?)`)
    .run(SIG, JSON.stringify(HELD));
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('an approved repair runs once after a restart', () => {
  it('the approval runs the stored call once, marks it applied and tells the Healer without a wake', async () => {
    expect((await approve()).status).toBe(200);
    await settle();
    expect(ran).toEqual([{ name: 'exec', arguments: HELD }]);
    const row = mockDb.current!.prepare("SELECT status, applied_at, result_summary FROM healer_proposals WHERE id = 'p-1'").get() as Record<string, unknown>;
    expect(row.status).toBe('approved');
    expect(row.applied_at).not.toBeNull();
    expect(row.result_summary).toBe('removed');
    expect(notices).toHaveLength(1);
    expect(notices[0].requiresResponse).toBe(false);
    expect(approvedProposals(), 'no cycle re-presents it').toEqual([]);

    expect((await approve()).status).not.toBe(200);
    await settle();
    expect(ran).toHaveLength(1);
  });

  it('a failed run is marked failed, never applied, and wakes the Healer', async () => {
    fails.now = true;
    expect((await approve()).status).toBe(200);
    await settle();
    const row = mockDb.current!.prepare("SELECT status, applied_at, result_summary FROM healer_proposals WHERE id = 'p-1'").get();
    expect(row).toEqual({ status: 'failed', applied_at: null, result_summary: 'rm: permission denied' });
    expect(notices.map((n) => n.requiresResponse)).toEqual([true]);
  });

  it('an approved stored call left unapplied is never handed back to the Healer to re-run', () => {
    mockDb.current!.prepare("UPDATE healer_proposals SET status = 'approved' WHERE id = 'p-1'").run();
    expect(approvedProposals()).toEqual([]);
  });
});
