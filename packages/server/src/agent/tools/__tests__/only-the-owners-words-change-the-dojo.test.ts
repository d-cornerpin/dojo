// Only the owner's own words change the Dojo itself: a call that updates it or switches a channel, a model, a voice,
// his In/Out or the tunnel is refused in a turn that answers anyone else. His own turns, engine turns and a call
// with no turn pass, and so does the main agent changing one of its helpers.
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

const HEALER = 'healer';
const REFUSED = "Only the owner's own words change the Dojo itself";
type TurnKind = 'owner' | 'contact' | 'helper' | 'notification' | 'engine';

/** Open `agent`'s turn as one that answers the owner, a contact or a helper, or one a notification or the engine started. */
function turn(agent: string, kind: TurnKind, taskId: string | null = null): void {
  const cp: TurnCounterparty = kind === 'helper'
    ? { kind: 'agent', name: 'ranger', relation: 'agent', channel: 'a2a', senderId: WORKER, threadId: 'thread-1', senderIsAgent: false }
    : { kind: 'user', name: kind === 'owner' ? 'the owner' : 'the neighbour', relation: kind === 'owner' ? 'owner' : 'known_contact',
        channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false };
  const ctx = openTurnContext(agent);
  ctx.address = computeTurnAddress({
    counterparty: cp, isEngineTurn: kind === 'engine', isNotificationTurn: kind === 'notification',
    inboundChannel: kind === 'owner' || kind === 'contact' ? 'imessage' : null, inboundContext: null, autoRoutes: true,
  });
  if (taskId) ctx.servedWork = resolveServedWork(taskId, null);
}

const resolveRef = (_entity: 'agent' | 'group', ref: string): { id: string; createdBy: string | null; label: string } | null => {
  const r = doneDb().prepare('SELECT id, created_by, name FROM agents WHERE id = ?').get(ref) as
    | { id: string; created_by: string | null; name: string } | undefined;
  return r ? { id: r.id, createdBy: r.created_by, label: r.name } : null;
};

/** What the tool door's gates answer for this call: the first refusal's words, or null when every gate lets it through.
 *  Used where running the real tool in a test would be wrong (an update, the tunnel). */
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
  doneDb().prepare("INSERT OR IGNORE INTO agents (id, name, status, classification) VALUES (?, 'Healer', 'idle', 'sensei')").run(HEALER);
  doneDb().prepare('UPDATE agents SET created_by = ? WHERE id = ?').run(MAIN, WORKER);
});
afterEach(() => { for (const a of [MAIN, WORKER, HEALER]) endTurnContext(a); });

describe("only the owner's words change the Dojo", () => {
  it('a turn that answers the owner passes', async () => {
    turn(MAIN, 'owner');
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
    expect(await refusal(MAIN, 'apply_update')).toBeNull();
  });

  it('a turn that answers a contact is refused at the real door, in plain words, and nothing changes', async () => {
    turn(MAIN, 'contact');
    const before = settings();
    const r = await call(MAIN, 'set_channel', SWITCH);
    expect(r.isError).toBe(true);
    expect(r.content.startsWith(`${NOTHING_RAN} ${REFUSED}`)).toBe(true);
    expect(r.content).toContain('this turn answers the neighbour (a known contact)');
    expect(r.content).toContain('Nothing was changed.');
    expect(settings()).toBe(before);
  });

  it('a turn a notification started is refused an update', async () => {
    turn(MAIN, 'notification');
    expect(await refusal(MAIN, 'apply_update')).toContain(REFUSED);
  });

  it('a turn that answers a helper is refused a voice change', async () => {
    turn(MAIN, 'helper');
    const words = await refusal(MAIN, 'set_voice');
    expect(words).toContain(REFUSED);
    expect(words).toContain('ranger (another agent)');
  });

  it('a turn the engine started, serving no work, may start the tunnel', async () => {
    turn(MAIN, 'engine');
    expect(await refusal(MAIN, 'tunnel', { action: 'start' })).toBeNull();
  });

  it('a call with no turn passes', async () => {
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
    openTurnContext(MAIN);
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('in a turn that answers a contact, looking at the tunnel passes and stopping it does not', async () => {
    turn(MAIN, 'contact');
    expect(await refusal(MAIN, 'tunnel', { action: 'status' })).toBeNull();
    expect(await refusal(MAIN, 'tunnel', { action: 'stop' })).toContain(REFUSED);
  });

  it('in a turn that answers a contact, the main agent may change a helper, but not itself', async () => {
    turn(MAIN, 'contact');
    expect(await refusal(MAIN, 'update_agent', { agent_id: WORKER, model_id: 'm' })).toBeNull();
    expect(await refusal(MAIN, 'update_agent', { agent_id: MAIN, model_id: 'm' })).toContain(REFUSED);
  });

  it('in a turn that answers a contact or a helper, the main agent may not switch a service agent', async () => {
    turn(MAIN, 'contact');
    expect(await refusal(MAIN, 'update_agent', { agent_id: WORKER, model_id: 'm' })).toBeNull();
    expect(await refusal(MAIN, 'update_agent', { agent_id: HEALER, model_id: 'm' })).toContain(REFUSED);
    turn(MAIN, 'helper');
    expect(await refusal(MAIN, 'update_agent', { agent_id: HEALER, model_id: 'm' })).toContain(REFUSED);
  });

  it('a helper that calls set_channel gets the primary-only refusal, as before', async () => {
    turn(WORKER, 'helper');
    const r = await call(WORKER, 'set_channel', SWITCH);
    expect(r.isError).toBe(true);
    expect(r.content).toContain('reserved for the primary agent');
    expect(r.content).not.toContain(REFUSED);
  });

  it("the Healer's switch of a helper's model passes", async () => {
    turn(HEALER, 'helper');
    expect(await refusal(HEALER, 'update_agent', { agent_id: WORKER, model_id: 'm' })).toBeNull();
  });

  /** A routine's task of the main agent, opened for the message `sourceMessageId` (or for none). */
  function routine(id: string, sourceMessageId: string | null): string {
    seedTask(id, MAIN);
    doneDb().prepare('UPDATE work SET source_message_id = ? WHERE id = ?').run(sourceMessageId, id);
    return id;
  }
  const CONTACT_TEXT = { channel: 'imessage', inbound_meta: JSON.stringify({ channel: 'imessage', accountKind: 'agent', authorized: true, relation: 'known_contact', sender: '+15550111' }) };
  const HELPER_ASSIGN = { lane: 'a2a', channel: 'a2a', source_agent_id: WORKER, inbound_meta: null };

  it('a run of a routine a contact asked for is refused at the real door, and nothing changes', async () => {
    turn(MAIN, 'engine', routine('task-routine-contact', ownerSays('Turn the texts off every night', CONTACT_TEXT)));
    const before = settings();
    const r = await call(MAIN, 'set_channel', SWITCH);
    expect(r.isError).toBe(true);
    expect(r.content.startsWith(`${NOTHING_RAN} ${REFUSED}`)).toBe(true);
    expect(r.content).toContain('this turn runs work someone else asked for, not him');
    expect(settings()).toBe(before);
  });

  it('a run of a routine a helper asked for is refused', async () => {
    turn(MAIN, 'engine', routine('task-routine-helper', ownerSays('Switch the channel off each night', HELPER_ASSIGN)));
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toContain('runs work someone else asked for');
  });

  it('a run of a routine the owner asked for passes', async () => {
    turn(MAIN, 'engine', routine('task-routine-owner', ownerSays('Turn the texts off every night')));
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('a run of a routine the agent opened on its own judgment passes', async () => {
    turn(MAIN, 'engine', routine('task-routine-own', null));
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });
});
