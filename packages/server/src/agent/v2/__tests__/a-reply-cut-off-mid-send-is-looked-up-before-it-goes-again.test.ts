// A restart during a send leaves the row pending with no detail saying so: a try after the first asks Messages
// for the words before they go again, and a file reply whose words are found sends only its file.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/imessage-sent-check.js', () => ({ messagesVerdictSince: vi.fn((): { state: string } => ({ state: 'unknown' })) }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { queuePendingAttachments } from '../../pending-attachments.js';
import { messagesVerdictSince } from '../../../services/imessage-sent-check.js';
import { freshReplyDb, imessage, personTurn, replyRows, testDb, AGENT, PERSON, T0 } from './helpers/reply-sender.js';
import { imessageTurn } from './helpers/imessage-turn.js';

const lookup = vi.mocked(messagesVerdictSince);

const plan = path.join(fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-test-cut-off-')), 'plan.pdf');
fs.writeFileSync(plan, 'a floor plan');

/** The restart mid-send: the row is pending, one try was leased and never ended, and no detail says what happened. */
const cutOff = (): void => {
  testDb().prepare('UPDATE deliveries SET attempts = 1, detail = NULL, next_attempt_at = ? WHERE payload_json IS NOT NULL').run(T0);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  freshReplyDb(runMigrations);
  lookup.mockReset();
  lookup.mockReturnValue({ state: 'unknown' });
});

describe('a reply cut off mid-send is looked up before it goes again', () => {
  it('is delivered from Messages when the words are there, and the send is never called', async () => {
    await routeTerminalReply(...personTurn('see you at noon', { channel: 'imessage' }));
    cutOff();
    lookup.mockReturnValue({ state: 'sent' });
    await deliverDueReplies(T0);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(imessage.send).not.toHaveBeenCalled();
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('is sent once when the words are not there', async () => {
    await routeTerminalReply(...personTurn('see you at noon', { channel: 'imessage' }));
    cutOff();
    await deliverDueReplies(T0);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(imessage.send).toHaveBeenCalledTimes(1);
    expect(imessage.send).toHaveBeenLastCalledWith(PERSON, 'see you at noon');
    expect(replyRows()).toMatchObject([{ outcome: 'delivered' }]);
  });

  it('a file reply whose words are found sends only its file', async () => {
    queuePendingAttachments(AGENT, [{ fileId: 'f1', filename: 'plan.pdf', mimeType: 'application/pdf', size: 12, path: plan, category: 'pdf' }]);
    const turn = imessageTurn();
    await turn.say('Here is the floor plan.');
    await turn.finalize();
    cutOff();
    lookup.mockReturnValue({ state: 'sent' });
    await deliverDueReplies(T0);
    expect(imessage.send).not.toHaveBeenCalled();
    expect(imessage.sent).toEqual([`file ${plan}`]);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });
});
