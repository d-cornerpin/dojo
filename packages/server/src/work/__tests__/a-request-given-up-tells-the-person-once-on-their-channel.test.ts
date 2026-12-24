// The Dojo gives a request up (four turns with nothing said, six cut turns, or an empty required reply): whoever wrote it
// gets one line on the channel they wrote on, in the Dojo's voice, and the agent sees that it went.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { deliverDueReplies } from '../../agent/v2/channel-sender.js';
import { freshReplyDb, imessage, testDb, AGENT, OWNER, PERSON, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { askOf } from './helpers/a-request-handed-back.js';
import { failureLines, turnsEnd } from './helpers/a-request-given-up.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  freshReplyDb(runMigrations);
});
const LINE = `Dojo: ${AGENT} couldn't answer your message ("North dock hours"). Please send it again if you still need an answer.`;
const titled = (id: string): void => { testDb().prepare("UPDATE work SET title = 'North dock hours' WHERE id = ?").run(`ask:${id}`); };

describe('a request given up tells the person once on their channel', () => {
  it('nothing for three silent turns; at the fourth one iMessage goes, the agent is told, and a later failure adds none', async () => {
    textFrom('m-1', PERSON, { relation: 'known_contact' });
    titled('m-1');
    turnsEnd('m-1', 1, 3);
    expect(failureLines()).toEqual([]);
    turnsEnd('m-1', 4, 4);
    expect(askOf('m-1').state).toBe('blocked');
    await deliverDueReplies(Date.now());
    expect(imessage.send.mock.calls).toEqual([[PERSON, LINE]]);
    const notice = testDb().prepare("SELECT content FROM messages WHERE content LIKE '%Dojo message sent%'").all() as Array<{ content: string }>;
    expect(notice).toHaveLength(1);
    expect(notice[0].content).toContain(LINE);
    expect(askOf('m-1').state, 'the line is no answer').toBe('blocked');

    testDb().prepare("UPDATE work SET state = 'open' WHERE id = 'ask:m-1'").run();
    turnsEnd('m-1', 5, 5);
    expect(failureLines()).toHaveLength(1);
  });

  it('six cut turns, not five', () => {
    textFrom('m-1', PERSON, { relation: 'known_contact' });
    turnsEnd('m-1', 1, 5, 'brake');
    expect(failureLines()).toEqual([]);
    turnsEnd('m-1', 6, 6, 'brake');
    expect(failureLines().map((l) => l.text)).toEqual([`Dojo: ${AGENT} couldn't answer your message. Please send it again if you still need an answer.`]);
  });

  it('an empty required reply gives up at once; two requests of one person given up by one turn get one line', () => {
    textFrom('m-1', PERSON, { relation: 'known_contact' });
    textFrom('m-2', PERSON, { relation: 'known_contact' });
    testDb().prepare("UPDATE work SET state = 'claimed' WHERE id = 'ask:m-2'").run();
    testDb().prepare("INSERT INTO work_events (work_id, kind, payload, actor, created_at) VALUES ('ask:m-2', 'claim_turn', json_object('turn_number', 1), 'engine', ?)").run(Date.now());
    turnsEnd('m-1', 1, 1, 'no_reply_intended', { forcedEmpty: true });
    expect([askOf('m-1').state, askOf('m-2').state]).toEqual(['blocked', 'blocked']);
    expect(failureLines()).toHaveLength(1);
  });

  it.each([
    ['sms', { smsFromNumber: PERSON, smsToNumber: '+12025550177' }],
    ['teams', { chatId: 'chat-1', chatType: 'dm' }],
    ['email', { relation: 'owner', emailMessageId: 'mail-1', emailService: 'gmail' }],
  ] as const)('%s: the line goes back the way the message came', (channel, extra) => {
    textFrom('m-1', channel === 'email' ? 'owner@example.com' : PERSON, { relation: 'known_contact', ...extra }, channel);
    turnsEnd('m-1', 1, 4);
    expect(failureLines().map((l) => [l.channel, l.outcome])).toEqual([[channel, 'pending']]);
  });

  it('the owner on iMessage hears it like anyone', () => {
    textFrom('m-1', OWNER, { relation: 'owner' });
    turnsEnd('m-1', 1, 4);
    expect(failureLines().map((l) => l.to)).toEqual([OWNER]);
  });
});
