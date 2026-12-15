// When a task whose hand-in the owner could already have read is sent back, he is told once per send-back:
// the title and the reason. A send-back of a task he was never shown tells him nothing.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { decide } from '../decide.js';
import { freshBoard, handedIn, call, stateOf, PM, WORKER, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const told = (): Array<{ key: string; value: string }> => doneDb().prepare(
  "SELECT key, value FROM healer_state WHERE scope = 'owner_told' ORDER BY key",
).all() as Array<{ key: string; value: string }>;

const lastDecisionId = (): number => (doneDb().prepare(
  "SELECT id FROM work_events WHERE work_id = ? AND kind = 'decided' ORDER BY id DESC LIMIT 1",
).get(TASK) as { id: number }).id;

async function sendBack(): Promise<void> {
  const r = await call(PM, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'send_back', reason: 'The totals page is missing' });
  expect(r.isError, r.content).toBe(false);
  expect(stateOf()).toBe('sent_back');
}

describe('the owner is told once when a shown task is sent back', () => {
  it('a hand-in the owner could read, sent back: one telling naming the title and the reason', async () => {
    freshBoard();
    await handedIn();
    await sendBack();
    await vi.dynamicImportSettled();
    const rows = told();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.key).toBe(`sentback:${lastDecisionId()}`);
    expect(rows[0]!.value).toContain('Write the report');
    expect(rows[0]!.value).toContain('The totals page is missing');
  });

  it('deciding the sent-back row again adds no second telling', async () => {
    freshBoard();
    await handedIn();
    await sendBack();
    await vi.dynamicImportSettled();
    expect(told()).toHaveLength(1);
    decide({ workId: TASK, deciderAgentId: PM, verdict: 'send_back', reason: 'The totals page is still missing' });
    await vi.dynamicImportSettled();
    expect(told()).toHaveLength(1);
  });

  it('a hand-in the owner could read, sent back by the owner himself: nothing told', async () => {
    freshBoard();
    await handedIn();
    const r = decide({ workId: TASK, deciderAgentId: null, verdict: 'send_back', reason: 'The totals page is missing' });
    expect(r.kind).toBe('decided');
    expect(stateOf()).toBe('sent_back');
    await vi.dynamicImportSettled();
    expect(told()).toHaveLength(0);
  });

  it('a hand-in with no owner-readable delivery, sent back: nothing told', async () => {
    freshBoard();
    doneDb().prepare("INSERT INTO audit_log (id, agent_id, action_type, target, result) VALUES (?, ?, 'exec', ?, 'success')")
      .run('audit-cmd-1', WORKER, 'npm test');
    const r = await call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'command', ref: 'npm test' }], note: 'Tests pass' });
    expect(r.isError, r.content).toBe(false);
    await sendBack();
    await vi.dynamicImportSettled();
    expect(told()).toHaveLength(0);
  });
});
