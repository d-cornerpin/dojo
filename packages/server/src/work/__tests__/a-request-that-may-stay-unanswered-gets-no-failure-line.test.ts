// The failure line goes to a person who waits on their own channel. A mail the agent may leave, another Dojo's agent and a
// person on the dashboard get none; one who is no longer approved is not written to.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { deliverDueReplies } from '../../agent/v2/channel-sender.js';
import { freshReplyDb, imessage, setApproved, OWNER, PERSON, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { askOf, contactAsks } from './helpers/a-request-handed-back.js';
import { failureLines, turnsEnd } from './helpers/a-request-given-up.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  freshReplyDb(runMigrations);
});
const mail = { emailMessageId: 'mail-1', emailService: 'gmail' };

describe('a request that may stay unanswered gets no failure line', () => {
  it.each([
    ['a contact\'s mail', () => textFrom('m-1', 'auntie@example.com', { ...mail, relation: 'known_contact' }, 'email')],
    ['the owner\'s mail to several people', () => textFrom('m-1', 'owner@example.com', { ...mail, relation: 'owner', chatType: 'group' }, 'email')],
    ['another Dojo\'s agent', () => textFrom('m-1', PERSON, { relation: 'known_contact', senderIsAgent: true })],
    ['a request on the dashboard', () => { contactAsks('m-1'); }],
  ])('%s', (_name, asks) => {
    asks();
    turnsEnd('m-1', 1, 6, 'provider_error');   // cut turns: the hold comes whatever the agent may leave
    expect(askOf('m-1').state).toBe('blocked');
    expect(failureLines()).toEqual([]);
  });

  it('a person taken off the approved list is not written to', async () => {
    textFrom('m-1', PERSON, { relation: 'known_contact' });
    setApproved([OWNER]);
    turnsEnd('m-1', 1, 4);
    await deliverDueReplies(Date.now());
    expect(imessage.send).not.toHaveBeenCalled();
  });
});
