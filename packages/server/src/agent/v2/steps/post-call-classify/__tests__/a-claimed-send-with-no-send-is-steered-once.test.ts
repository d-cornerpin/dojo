// A reply the decision model says claims a send to someone else, on a turn whose request has no send to anyone
// else, is held and steered once; a real send stands it down, and with no verdict the floor stands down. A send made
// before this request is named in the steer, so a true reply about it is not pushed into a second send.
// Driven through runPostCallClassify on the real migration chain, with the decision model stubbed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { runMigrations } from '../../../../../db/migrations.js';
import { endTurn, modelSays, steered } from './post-call-kit.js';

const CLAIM = 'Sent, the photo and the words went to the contact.';
beforeEach(() => {
  const db = new Database(':memory:');
  kit.db = db;
  runMigrations(db);
});

const OWNER = '+12025550100';
const byText = { counterparty: { kind: 'user', relation: 'owner', channel: 'imessage', senderId: OWNER } };
const sent = (to: string, outcome = 'delivered', when = '+1 minute', tool = 'imessage_send', channel = 'imessage'): void => {
  (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES (?, 'courier', 6, ?, ?, ?, ?, datetime('now', ?))`).run(`d-${to}-${outcome}-${tool}`, tool, channel, to, outcome, when);
};
const sentToContact = (when = '+1 minute'): void => sent('+12025550142', 'delivered', when);

describe('a claimed send with no send is steered once', () => {
  it('a claim and no send for the request: one steer', async () => {
    modelSays({ claims_sent_to_third_party: true });
    expect(steered(await endTurn(CLAIM)).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('a claim and a real send to the contact for the request: none', async () => {
    sentToContact();
    modelSays({ claims_sent_to_third_party: true });
    expect(steered(await endTurn(CLAIM))).not.toContain('ungrounded-claim');
  });

  it('a claim about a send before this request: the steer names that send', async () => {
    sentToContact('-18 hours');
    modelSays({ claims_sent_to_third_party: true });
    const fired = (await endTurn(CLAIM)).state.steerQueue.fired.filter((e) => e.floor === 'ungrounded-claim');
    expect(fired).toHaveLength(1);
    expect(fired[0].content).toContain('+12025550142');
  });

  it('a claim and a send only to the person being replied to: one steer', async () => {
    sent(OWNER);
    modelSays({ claims_sent_to_third_party: true });
    const out = await endTurn(CLAIM, [{ name: 'imessage_send' }], undefined, {}, byText);
    expect(steered(out).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('a claim and a queued send to someone else for the request: none', async () => {
    sent('+12025550142', 'pending');
    modelSays({ claims_sent_to_third_party: true });
    expect(steered(await endTurn(CLAIM, [], undefined, {}, byText))).not.toContain('ungrounded-claim');
  });

  it('a claimed send to the person being replied to and no send: one steer', async () => {
    modelSays({ claims_sent_to_counterparty: true });
    expect(steered(await endTurn(CLAIM, [], undefined, {}, byText)).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('a claimed send to the person being replied to and an email to them: none', async () => {
    (kit.db as Database.Database).prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES ('g-user', 'user', 0, 'owner@example.com', 1)").run();
    sent('owner@example.com', 'delivered', '+1 minute', 'gmail_send', 'email');
    modelSays({ claims_sent_to_counterparty: true });
    expect(steered(await endTurn(CLAIM, [], undefined, {}, byText))).not.toContain('ungrounded-claim');
  });

  it('a claimed send to the person being replied to and only the reply itself: one steer', async () => {
    sent(OWNER, 'delivered', '+1 minute', 'auto-route');
    modelSays({ claims_sent_to_counterparty: true });
    expect(steered(await endTurn(CLAIM, [], undefined, {}, byText)).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('a claimed send to someone else and a send tool only to the person being replied to: one steer', async () => {
    sent(OWNER);
    modelSays({ claims_sent_to_third_party: true });
    expect(steered(await endTurn(CLAIM, [], undefined, {}, byText)).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('no verdict from the decision model: the floor stands down', async () => {
    modelSays(null);
    expect(steered(await endTurn(CLAIM))).not.toContain('ungrounded-claim');
  });
});
