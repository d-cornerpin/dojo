// A routine, reminder or task the owner asked for in a call or a text never unlocks the Dojo controls when it runs
// later on an engine turn, even though the message is stamped as his: he changes the Dojo itself from the dashboard.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { doneDb, seedTask } from '../../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, call, ownerSays, MAIN, WORKER } from '../../../work/done/__tests__/helpers/decision-world.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { computeTurnAddress } from '../../v2/turn-address.js';
import { resolveServedWork } from '../../v2/stale-work-ids.js';
import { gatesForCall } from '../gates.js';
import { evaluateGate } from '../gate-eval.js';
import { NOTHING_RAN } from '../../engine-lines.js';
import type { TurnCounterparty } from '../../v2/counterparty.js';

/** Open MAIN's turn as one the engine started, serving the routine's task. */
function engineRun(taskId: string): void {
  const cp: TurnCounterparty = { kind: 'user', name: 'the neighbour', relation: 'known_contact', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false };
  const ctx = openTurnContext(MAIN);
  ctx.address = computeTurnAddress({ counterparty: cp, isEngineTurn: true, isNotificationTurn: false, inboundChannel: null, inboundContext: null, autoRoutes: true });
  ctx.servedWork = resolveServedWork(taskId, null);
}

/** A routine task of the main agent, opened for the message `sourceMessageId`. */
function routine(id: string, sourceMessageId: string | null): string {
  seedTask(id, MAIN);
  doneDb().prepare('UPDATE work SET source_message_id = ? WHERE id = ?').run(sourceMessageId, id);
  return id;
}

/** The owner's own message arriving on `channel`, stamped as his by the ingest door. */
function said(text: string, channel: string): string {
  return ownerSays(text, { channel, inbound_meta: JSON.stringify({ channel, accountKind: 'agent', authorized: true, relation: 'owner', sender: '+15550100' }) });
}

const resolveRef = (_entity: 'agent' | 'group', ref: string): { id: string; createdBy: string | null; label: string } | null => {
  const r = doneDb().prepare('SELECT id, created_by, name FROM agents WHERE id = ?').get(ref) as
    | { id: string; created_by: string | null; name: string } | undefined;
  return r ? { id: r.id, createdBy: r.created_by, label: r.name } : null;
};

/** What the gates answer for this call: the first refusal's words, or null when every gate lets it through. */
async function refusal(agent: string, name: string, args: Record<string, unknown> = {}): Promise<string | null> {
  for (const gate of gatesForCall(name, args)) {
    const out = await evaluateGate(gate, { agentId: agent, name, args, resolveRef });
    if (!out.verdict.allowed) return out.verdict.blockedMessage ?? out.verdict.reason;
  }
  return null;
}

const settings = (): string => JSON.stringify(doneDb().prepare('SELECT key, value FROM config ORDER BY key').all());
/** A switch of a channel that does not exist: past the gate it changes nothing, so it is safe to send through the real door. */
const SWITCH = { channel: 'no-such-channel', enabled: false };

beforeEach(() => {
  freshBoard();
  doneDb().prepare('UPDATE agents SET created_by = ? WHERE id = ?').run(MAIN, WORKER);
});
afterEach(() => { for (const a of [MAIN, WORKER]) endTurnContext(a); });

describe('a routine asked for by call or text never unlocks the Dojo controls', () => {
  it('a run of a routine he asked for by text is refused at the real door, and nothing changes', async () => {
    engineRun(routine('task-routine-sms', said('Switch the channel off each night', 'sms')));
    const before = settings();
    const r = await call(MAIN, 'set_channel', SWITCH);
    expect(r.isError).toBe(true);
    expect(r.content.startsWith(`${NOTHING_RAN} Only the owner's own words change the Dojo itself`)).toBe(true);
    expect(r.content).toContain('dashboard');
    expect(r.content).toContain('Nothing was changed.');
    expect(settings()).toBe(before);
  });

  it('a run of a routine he asked for by call is refused an update', async () => {
    engineRun(routine('task-routine-phone', said('Turn the texts off every night', 'phone')));
    const words = await refusal(MAIN, 'apply_update');
    expect(words?.startsWith(NOTHING_RAN)).toBe(true);
    expect(words).toContain('dashboard');
    expect(words).toContain('Nothing was changed.');
  });

  it('a run of a routine he asked for on iMessage passes', async () => {
    engineRun(routine('task-routine-imessage', said('Switch the channel off each night', 'imessage')));
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('a run of a routine he asked for on the dashboard passes', async () => {
    engineRun(routine('task-routine-dashboard', ownerSays('Switch the channel off each night')));
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('in a text run, looking at the tunnel still passes', async () => {
    engineRun(routine('task-routine-sms-tunnel', said('Turn the texts off every night', 'sms')));
    expect(await refusal(MAIN, 'tunnel', { action: 'status' })).toBeNull();
  });
});
