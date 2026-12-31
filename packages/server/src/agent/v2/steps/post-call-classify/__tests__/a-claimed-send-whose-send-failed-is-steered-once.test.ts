// A reply the decision model says claims a send, on a turn whose send failed, is held and steered once. A send that went
// for the request to the same side stands it down; one to the other side does not, nor does the reply itself.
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
const row = (to: string, outcome: string, tool = 'imessage_send', channel = 'imessage'): void => {
  (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES (?, 'courier', 7, ?, ?, ?, ?, datetime('now', '+1 minute'))`).run(`d-${to}-${outcome}-${tool}`, tool, channel, to, outcome);
};
const CONTACT = '+12025550142';
const holds = async (verdicts: Parameters<typeof modelSays>[0]): Promise<number> => {
  modelSays(verdicts);
  return steered(await endTurn(CLAIM, [], undefined, {}, byText)).filter((f) => f === 'ungrounded-claim').length;
};
const TO_OTHERS = { claims_sent_to_third_party: true }, TO_THEM = { claims_sent_to_counterparty: true };

describe('a claimed send whose send failed is steered once', () => {
  it.each(['failed', 'suppressed', 'held'])('a send to a contact recorded as %s: one steer', async (outcome) => {
    row(CONTACT, outcome);
    expect(await holds(TO_OTHERS)).toBe(1);
  });

  it.each(['delivered', 'pending'])('it failed and was then %s: none', async (outcome) => {
    row(CONTACT, 'failed');
    row(CONTACT, outcome);
    expect(await holds(TO_OTHERS)).toBe(0);
  });

  it('it failed and only the person being replied to got a message: one steer', async () => {
    row(CONTACT, 'failed');
    row(OWNER, 'delivered');
    expect(await holds(TO_OTHERS)).toBe(1);
  });

  it('a send to the person being replied to failed and only the reply itself reached them: one steer', async () => {
    row(OWNER, 'failed');
    row(OWNER, 'delivered', 'auto-route');
    expect(await holds(TO_THEM)).toBe(1);
  });

  it('a true claim of an email to them while a send to a contact failed: none', async () => {
    (kit.db as Database.Database).prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES ('g-user', 'user', 0, 'owner@example.com', 1)").run();
    row(CONTACT, 'failed');
    row('owner@example.com', 'delivered', 'gmail_send', 'email');
    expect(await holds(TO_THEM)).toBe(0);
  });

  it('no verdict from the decision model: the floor stands down', async () => {
    row(CONTACT, 'failed');
    expect(await holds(null)).toBe(0);
  });
});
