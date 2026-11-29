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

const sentToContact = (when = '+1 minute'): void => {
  (kit.db as Database.Database).prepare(`INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, created_at)
    VALUES ('d-1', 'courier', 6, 'imessage_send', 'imessage', '+12025550142', 'delivered', datetime('now', ?))`).run(when);
};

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

  it('no verdict from the decision model: the floor stands down', async () => {
    modelSays(null);
    expect(steered(await endTurn(CLAIM))).not.toContain('ungrounded-claim');
  });
});
