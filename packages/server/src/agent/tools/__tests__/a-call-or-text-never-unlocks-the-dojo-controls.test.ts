// A phone call or an SMS that shows the owner's number never unlocks the Dojo's own controls: updates, channels,
// models, voices, his In/Out and the tunnel are changed by him from the dashboard. Every other turn is unchanged.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('../../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { doneDb } from '../../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, call, MAIN, WORKER } from '../../../work/done/__tests__/helpers/decision-world.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { computeTurnAddress } from '../../v2/turn-address.js';
import { gatesForCall } from '../gates.js';
import { evaluateGate } from '../gate-eval.js';
import { NOTHING_RAN } from '../../engine-lines.js';
import type { Channel } from '@dojo/shared';
import type { TurnCounterparty } from '../../v2/counterparty.js';

/** Open `agent`'s turn as the owner's, arriving on `channel`. */
function ownerTurn(agent: string, channel: Channel): void {
  const cp: TurnCounterparty = { kind: 'user', name: 'the owner', relation: 'owner', channel, senderId: null, threadId: null, senderIsAgent: false };
  openTurnContext(agent).address = computeTurnAddress({ counterparty: cp, isEngineTurn: false, isNotificationTurn: false, inboundChannel: null, inboundContext: null, autoRoutes: true });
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

beforeEach(() => { freshBoard(); doneDb().prepare('UPDATE agents SET created_by = ? WHERE id = ?').run(MAIN, WORKER); });
afterEach(() => { for (const a of [MAIN, WORKER]) endTurnContext(a); });

describe('a call or a text never unlocks the Dojo controls', () => {
  it('an owner turn on a live call is refused an update and a channel change, in plain words', async () => {
    ownerTurn(MAIN, 'phone');
    for (const [name, args] of [['set_channel', SWITCH], ['apply_update', {}]] as const) {
      const words = await refusal(MAIN, name, args);
      expect(words?.startsWith(NOTHING_RAN)).toBe(true);
      expect(words).toContain('dashboard');
      expect(words).toContain('Nothing was changed.');
    }
  });

  it('an owner turn by text is refused starting the tunnel', async () => {
    ownerTurn(MAIN, 'sms');
    expect(await refusal(MAIN, 'tunnel', { action: 'start' })).toContain('dashboard');
  });

  it('in a call, looking at the tunnel still passes', async () => {
    ownerTurn(MAIN, 'phone');
    expect(await refusal(MAIN, 'tunnel', { action: 'status' })).toBeNull();
  });

  it('an owner turn on iMessage still passes', async () => {
    ownerTurn(MAIN, 'imessage');
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('an owner turn on the dashboard still passes', async () => {
    ownerTurn(MAIN, 'dashboard');
    expect(await refusal(MAIN, 'set_channel', SWITCH)).toBeNull();
  });

  it('at the real door a call changes nothing', async () => {
    ownerTurn(MAIN, 'phone');
    const before = settings();
    const r = await call(MAIN, 'set_channel', SWITCH);
    expect(r.isError).toBe(true);
    expect(r.content.startsWith(NOTHING_RAN)).toBe(true);
    expect(settings()).toBe(before);
  });
});
