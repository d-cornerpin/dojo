// On a text turn from the owner, an email delivered to the owner's own connected mailbox answers a reply that says
// "I emailed you", and is not a send to someone else. Driven through runPostCallClassify on the real migration chain,
// with the decision model stubbed and the owner's mailbox a connected user account.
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

const CLAIM = 'Done, I emailed you the report.';
const fromOwner = { counterparty: { kind: 'user', relation: 'owner', channel: 'imessage', senderId: '+12025550100' } };
const fromContact = { counterparty: { kind: 'user', relation: 'known_contact', channel: 'imessage', senderId: '+12025550142' } };

beforeEach(() => {
  const db = new Database(':memory:');
  kit.db = db;
  runMigrations(db);
  db.prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES ('g-user', 'user', 0, 'owner@example.com', 1)").run();
  // The turn's own send failed, so the claim is examined.
  db.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES ('d-failed', 'courier', 7, 'gmail_send', 'email', 'sam@example.com', 'failed', datetime('now'))`).run();
});

const emailed = (to: string): void => {
  (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES (?, 'courier', 6, 'gmail_send', 'email', ?, 'delivered', datetime('now', '+1 minute'))`).run(`d-${to}`, to);
};
const claimSteers = async (by: object): Promise<number> =>
  steered(await endTurn(CLAIM, [], undefined, {}, by)).filter((f) => f === 'ungrounded-claim').length;

describe('an email to the owner answers "I emailed you"', () => {
  it('the owner on iMessage and an email delivered to the owner\'s mailbox: none', async () => {
    emailed('owner@example.com');
    modelSays({ claims_sent_to_counterparty: true });
    expect(await claimSteers(fromOwner)).toBe(0);
  });

  it('the owner on iMessage and no other send: one steer', async () => {
    modelSays({ claims_sent_to_counterparty: true });
    expect(await claimSteers(fromOwner)).toBe(1);
  });

  it('a claimed send to someone else and only the email to the owner: one steer', async () => {
    emailed('owner@example.com');
    modelSays({ claims_sent_to_third_party: true });
    expect(await claimSteers(fromOwner)).toBe(1);
  });

  it('a contact who is not the owner and an email to the owner\'s mailbox: one steer', async () => {
    emailed('owner@example.com');
    modelSays({ claims_sent_to_counterparty: true });
    expect(await claimSteers(fromContact)).toBe(1);
  });
});
