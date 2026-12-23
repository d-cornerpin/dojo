// A reply spoken while it streams is heard only when a sentence reached the caller: a sentence the call dropped,
// or one no engine could speak, leaves the pill reading "not delivered", as a whole reply that was dropped does.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../../../db/connection.js', async () => (await import('../../../__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'withheld' }));
vi.mock('../../../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => false }));
vi.mock('../link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const call: { session: { isEnded: () => boolean; queueAgentSay: () => Promise<boolean> } | undefined } = { session: undefined };
vi.mock('../../../../../twilio/call-session.js', () => ({ getCallSession: () => call.session }));

import { runMigrations } from '../../../../../db/migrations.js';
import { routeTerminalReply } from '../route-reply.js';
import { endTurnContext, type TurnContext } from '../../../../turn-context.js';
import { freshReplyDb, personTurn, AGENT } from '../../../__tests__/helpers/reply-sender.js';
import { liveTurn } from '../../../__tests__/helpers/live-turn.js';
import { CONV } from '../../../__tests__/helpers/text-request.js';

beforeEach(() => { call.session = undefined; return freshReplyDb(runMigrations); });

describe('a streamed phone reply nobody heard is not delivered', () => {
  // The bag as `model-call.ts` leaves it after a streamed answer: sentences handed to the call, whatever
  // each came to, and an empty buffer at the turn's end.
  async function pillFor(said: Promise<boolean>[], streamed = true): Promise<string[]> {
    call.session = { isEnded: () => false, queueAgentSay: async () => true };
    const [state, ctx] = personTurn('I will remind you at five.', { channel: 'phone' } as never, 1, { phoneCallSid: 'CA-live', phoneFromNumber: '+12025550100' });
    const bag = liveTurn(AGENT, { turnNumber: 1, root: { kind: 'ask', id: 'm-live', sourceMessageId: 'm-live', conversationId: CONV } });
    bag.phoneStreamFlushedAny = streamed;
    bag.phoneStreamSaid = said;
    (ctx as unknown as { turnCtx: TurnContext }).turnCtx = bag;
    const pills: string[] = [];
    (ctx as unknown as { persistRoutingMarker: (l: string) => void }).persistRoutingMarker = (l) => { pills.push(l); };
    await routeTerminalReply(state, ctx);
    endTurnContext(AGENT);
    return pills;
  }

  it('every streamed sentence dropped leaves nothing for the caller to have heard', async () => {
    const pills = await pillFor([Promise.resolve(false), Promise.resolve(false)], true);
    expect(pills).toHaveLength(1);
    expect(pills[0]).toContain('phone call to');
    expect(pills[0]).toContain('not delivered');
  });

  it('one streamed sentence queued to the caller carries no state', async () => {
    const pills = await pillFor([Promise.resolve(false), Promise.resolve(true)], true);
    expect(pills).toHaveLength(1);
    expect(pills[0]).toContain('phone call to');
    expect(pills[0]).not.toContain('not delivered');
  });

  it('a reply spoken whole is judged on its own answer', async () => {
    const pills = await pillFor([], false);
    expect(pills).toHaveLength(1);
    expect(pills[0]).toContain('phone call to');
    expect(pills[0]).not.toContain('not delivered');
  });
});
