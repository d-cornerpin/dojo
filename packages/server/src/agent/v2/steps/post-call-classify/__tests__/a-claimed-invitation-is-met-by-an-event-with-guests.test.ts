// An invitation emailed to an event's guests is a send to somebody else: a reply that truly says it went is not
// questioned, and an event with no guests answers no claim. Driven through runPostCallClassify on the real migration
// chain with the receipt the calendar tools write, the decision model stubbed.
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
import { writeToolReceipt } from '../../../../../receipts/store.js';
import { endTurn, modelSays, steered } from './post-call-kit.js';

beforeEach(() => {
  const db = new Database(':memory:');
  kit.db = db;
  runMigrations(db);
  db.prepare("INSERT INTO agents (id, name) VALUES ('courier', 'Courier')").run();
  // The turn's own send failed, so the claim is examined.
  db.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES ('d-failed', 'courier', 7, 'gmail_send', 'email', NULL, 'failed', datetime('now'))`).run();
});

const event = (guests: string | null, tool = 'calendar_create'): void => {
  writeToolReceipt({ agentId: 'courier', tool, tier: 1, verified: true, basis: 'provider-id', recipient: guests, detail: guests ? { invited: true } : {} });
};
const claim = async (): Promise<string[]> => {
  modelSays({ claims_sent_to_third_party: true });
  return steered(await endTurn('I sent Oskar the invite.'));
};
const OWNER = 'owner@example.com';
const claimToThem = async (): Promise<string[]> => {
  modelSays({ claims_sent_to_counterparty: true });
  const counterparty = { kind: 'user', relation: 'owner', channel: 'imessage', senderId: OWNER };
  return steered(await endTurn('I sent you the invite.', [], undefined, {}, { counterparty }));
};

describe('a claimed invitation is met by an event with guests', () => {
  it('an event with a guest: the claim is not questioned', async () => {
    event('oskar@example.com');
    expect(await claim()).not.toContain('ungrounded-claim');
  });

  it('an event with no guests: one steer', async () => {
    event(null);
    expect((await claim()).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });

  it('the person replied to is the only guest: their claim is not questioned', async () => {
    event(OWNER);
    expect(await claimToThem()).not.toContain('ungrounded-claim');
  });

  it('the person replied to is a guest of an updated event: their claim is not questioned', async () => {
    event(OWNER, 'calendar_update_ms');
    expect(await claimToThem()).not.toContain('ungrounded-claim');
  });

  it('the person replied to was invited to a shared file: their claim is not questioned', async () => {
    event(OWNER, 'onedrive_share');
    expect(await claimToThem()).not.toContain('ungrounded-claim');
  });

  it('the person replied to and an event with no guests: one steer', async () => {
    event(null);
    expect((await claimToThem()).filter((f) => f === 'ungrounded-claim')).toHaveLength(1);
  });
});
