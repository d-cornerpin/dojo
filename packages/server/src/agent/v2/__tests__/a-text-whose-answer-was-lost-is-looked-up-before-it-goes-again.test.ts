// The line drops after Twilio took a text: before the next try its own message list is asked for the same words, and
// a text found there is counted as sent, not posted again.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../services/imessage-bridge.js', async (orig) => (await import('./helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../steps/finalize/link-backstop.js', () => ({ appendUndeliveredLinks: async (s: unknown) => s }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../twilio/auth.js', () => ({ getDefaultFromNumber: () => '+12025550116', isSmsEnabled: () => true, getTwilioCreds: () => ({ sid: 'AC1', token: 't' }) }));

import { runMigrations } from '../../../db/migrations.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { freshReplyDb, personTurn, replyRows, testDb, PERSON, T0 } from './helpers/reply-sender.js';

const taken: string[] = [];
let posts = 0;
let listStatus = 200;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  freshReplyDb(runMigrations);
  testDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('twilio_sms_approved_senders', JSON.stringify([{ address: PERSON, name: 'a person' }]));
  taken.length = 0; posts = 0; listStatus = 200;
  vi.stubGlobal('fetch', async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'POST') {
      if (listStatus !== 200) return new Response('{}', { status: listStatus });
      return new Response(JSON.stringify({ messages: taken.map((body) => ({ sid: 'SM1', body, status: 'sent', date_created: new Date().toUTCString() })) }));
    }
    posts += 1;
    taken.push(new URLSearchParams(init.body).get('Body')!);
    throw new Error('the connection dropped before the answer');
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a text whose answer was lost is looked up before it goes again', () => {
  it('the second try finds it in Twilio\'s list and posts nothing', async () => {
    await routeTerminalReply(...personTurn('a short answer', { channel: 'sms' }, 1, { smsFromNumber: PERSON }));
    testDb().prepare("UPDATE deliveries SET created_at = datetime(?, 'unixepoch') WHERE payload_json IS NOT NULL").run(T0 / 1000);
    await deliverDueReplies(T0);
    expect(replyRows()).toMatchObject([{ outcome: 'pending' }]);
    await deliverDueReplies(T0 + 30_000);
    expect(posts).toBe(1);
    expect(replyRows()).toMatchObject([{ outcome: 'delivered', attempts: 2 }]);
  });

  it('a list that answers 503 is no answer: nothing is posted and the reply still waits', async () => {
    await routeTerminalReply(...personTurn('a short answer', { channel: 'sms' }, 1, { smsFromNumber: PERSON }));
    await deliverDueReplies(T0);
    listStatus = 503;
    await deliverDueReplies(T0 + 30_000);
    expect(posts).toBe(1);
    expect(replyRows()).toMatchObject([{ outcome: 'pending', attempts: 2 }]);
  });
});
