// A contact who texts the agent and is then emailed at an address no store ties to anyone: the email may be theirs,
// so their "I emailed you" is not steered. An email to an address a contact row gives to someone else still is.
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

const CLAIM = 'Done, I emailed you the report.';
const fromContact = { counterparty: { kind: 'user', relation: 'known_contact', channel: 'imessage', senderId: '+12025550111' } };

beforeEach(() => {
  const db = new Database(':memory:');
  kit.db = db;
  runMigrations(db);
  db.prepare(`INSERT INTO contacts (id, display_name, emails) VALUES ('c-other', 'Other Example', '["other@example.com"]')`).run();
  // The turn's own send failed, so the claim is examined.
  db.prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES ('d-failed', 'courier', 7, 'gmail_send', 'email', 'sam.old@example.com', 'failed', datetime('now'))`).run();
});

const emailed = (to: string): void => {
  (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES (?, 'courier', 6, 'gmail_send', 'email', ?, 'delivered', datetime('now', '+1 minute'))`).run(`d-${to}`, to);
};
const claimSteers = async (): Promise<number> => {
  modelSays({ claims_sent_to_counterparty: true });
  return steered(await endTurn(CLAIM, [], undefined, {}, fromContact)).filter((f) => f === 'ungrounded-claim').length;
};

describe('a send to a contact\'s other address answers their claim', () => {
  it('an email to an address no store knows: none', async () => {
    emailed('sam@example.com');
    expect(await claimSteers()).toBe(0);
  });

  it('an email to an address a contact row gives to another contact: one steer', async () => {
    emailed('other@example.com');
    expect(await claimSteers()).toBe(1);
  });

  it('a hand-off to a helper agent: one steer', async () => {
    (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
      VALUES ('d-a2a', 'courier', 6, 'send_to_agent', 'a2a', 'helper-agent', 'delivered', datetime('now', '+1 minute'))`).run();
    expect(await claimSteers()).toBe(1);
  });

  it('no other send: one steer', async () => {
    expect(await claimSteers()).toBe(1);
  });
});
