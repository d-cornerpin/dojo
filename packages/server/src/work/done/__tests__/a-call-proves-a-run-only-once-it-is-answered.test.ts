// A placed call's receipt says only that it was placed. While it rings the run waits and the receipt proves nothing;
// once answered, the opening words are the run's delivery; a call nobody answers is recorded as reaching nobody.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { openTurnContext, endTurnContext } from '../../../agent/turn-context.js';
import { withOutboundAsync, outboundIntentForTool, recordAtDoor } from '../../../agent/v2/outbound.js';

import { resolvePendingDelivery, recordedId } from '../../../agent/v2/deliveries.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { turnRow } from '../../../agent/v2/__tests__/helpers/live-turn.js';
import { runsReadyToCloseOnDelivery } from '../../occurrences.js';
import { checkProof } from '../proof.js';
import { freshBoard, call, WORKER, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const NUMBER = '+12025550121';

/** A routine's run whose worker calls and hands it in during its own turn. */
async function calledAndHandedIn(): Promise<{ delivery: string; receipt: string }> {
  freshBoard();
  const at = Date.now() - 30_000;
  doneDb().prepare("UPDATE work SET task_kind = 'reminder', repeat_interval = 1, repeat_unit = 'days', schedule_status = 'running' WHERE id = ?").run(TASK);
  doneDb().prepare(
    `INSERT INTO work (id, kind, parent_id, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, sequence, opened_at, updated_at)
     VALUES ('run-1', 'occurrence', ?, ?, 'schedule', 'schedule', 'run-1', 'open', 'occurrence', 0, 0, 'a run', 1, ?, ?)`,
  ).run(TASK, WORKER, at, at);
  const turn = openTurnContext(WORKER);
  turn.turnNumber = turnRow(WORKER, 1, { kind: 'occurrence', id: 'run-1' });
  turn.root = { kind: 'occurrence', id: 'run-1' } as never;
  let delivery = '';
  let receipt = '';
  try {
    const args = { to: NUMBER, opening_message: 'Good morning, the car is booked for eight.' };
    await withOutboundAsync(outboundIntentForTool(WORKER, 'voice_call', args, null)!, async () => {
      delivery = recordedId(recordAtDoor({ outcome: 'pending', channel: 'phone', tool: 'phone-door', recipientId: NUMBER, detail: 'call placed' }))!;
      receipt = writeToolReceipt({ agentId: WORKER, tool: 'voice_call', tier: 1, verified: true, basis: 'provider-id', providerId: 'CA-1', recipient: NUMBER, detail: { status: 'placed' } })!;
    });
    const r = await call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'receipt', ref: receipt }], note: 'Called the owner' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('a call nobody has answered');
  } finally { endTurnContext(WORKER); }
  doneDb().prepare("INSERT INTO work_events (work_id, kind, actor, payload, created_at) VALUES (?, 'handed_in', 'engine', '{\"waits\":1}', ?)").run(TASK, Date.now());
  doneDb().prepare("UPDATE work SET state = 'handed_in' WHERE id = ?").run(TASK);
  return { delivery, receipt };
}

const proves = (kind: 'receipt' | 'delivery', ref: string): boolean =>
  checkProof(TASK, WORKER, 'finished', [{ kind, ref }], true).ok;

describe('a call proves a run only once it is answered', () => {
  it('waits while it rings, then closes the run on the answered call', async () => {
    const { delivery, receipt } = await calledAndHandedIn();
    expect(runsReadyToCloseOnDelivery()).toEqual([]);
    resolvePendingDelivery(delivery, { outcome: 'delivered', detail: 'call answered', payload: { text: 'Good morning, the car is booked for eight.' } });
    expect(runsReadyToCloseOnDelivery()).toEqual([{ occurrenceId: 'run-1', taskId: TASK, deliveryId: delivery, handedIn: true }]);
    expect([proves('delivery', delivery), proves('receipt', receipt)]).toEqual([true, true]);
  });

  it('an answered call with no opening words closes the run too', async () => {
    const { delivery, receipt } = await calledAndHandedIn();
    resolvePendingDelivery(delivery, { outcome: 'delivered', detail: 'call answered', payload: { answered: 'The call was answered and held live.' } });
    expect([proves('delivery', delivery), proves('receipt', receipt)]).toEqual([true, true]);
  });

  it('a call nobody answers proves nothing and leaves the run to be recorded as reaching nobody', async () => {
    const { delivery, receipt } = await calledAndHandedIn();
    resolvePendingDelivery(delivery, { outcome: 'failed', detail: 'call not answered (no-answer)' });
    expect(runsReadyToCloseOnDelivery()).toEqual([{ occurrenceId: 'run-1', taskId: TASK, deliveryId: null, handedIn: true }]);
    expect([proves('delivery', delivery), proves('receipt', receipt)]).toEqual([false, false]);
  });
});
