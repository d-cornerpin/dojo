// A final reply that opens with the words already texted beside a tool call sends only what follows them: the
// person hears those words once.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../../db/migrations.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, imessage, AGENT, PERSON } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { CONV, askRow, turnRow } from './helpers/text-request.js';
import { pickedUp } from './helpers/live-turn.js';
import { settleAsksAtTurnFinalize } from '../../../work/ask-settlement.js';

beforeEach(() => {
  freshReplyDb(runMigrations);
});

describe('a final reply that starts with the start line texts only the rest', () => {
  it('the opening words go once, and only the words after them go again', async () => {
    const turn = imessageTurn();
    await turn.startLine('Paris.');
    await turn.say('Paris.\n\nFive files changed.');
    await turn.finalize();
    await deliverDueReplies(Date.now());
    expect(imessage.send.mock.calls).toEqual([[PERSON, 'Paris.'], [PERSON, 'Five files changed.']]);
  });

  it('a reply that is only the start line again still answers the request', async () => {
    const ask = claimedAsk('m-1', CONV, 1);
    turnRow(1, false);
    const turn = imessageTurn();
    await turn.startLine('Paris.');
    await turn.say('Paris.');
    await turn.finalize();
    turnRow(1, true);
    pickedUp(AGENT, 1);
    settleAsksAtTurnFinalize({ agentId: AGENT, turnNumber: 1 });
    await deliverDueReplies(Date.now());
    expect(imessage.send.mock.calls).toEqual([[PERSON, 'Paris.']]);
    expect(askRow(ask).state).toBe('done');
  });

  it('a cut that would fall inside a word sends the whole reply', async () => {
    const turn = imessageTurn();
    await turn.startLine('Let me check');
    await turn.say('Let me check. It is free.');
    await turn.finalize();
    await deliverDueReplies(Date.now());
    expect(imessage.send.mock.calls).toEqual([[PERSON, 'Let me check'], [PERSON, 'Let me check. It is free.']]);
  });
});
