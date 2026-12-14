// A helper's new mail to a person who is not the owner and is on no approved list is held once with a short checklist;
// the same call, or a corrected mail to the same people, then goes. The main agent's mail is not held.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../../../db/migrations.js';
import { deriveLegacyGrants } from '../../../../access/derive.js';
import { forgetAccessGrants } from '../../../../access/read.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';

const HELPER = 'mail-helper';          // its mail grant reaches everyone
const MAIN = 'primary';                // the main agent's id in a new Dojo
const MAIL = { to: 'stranger@example.com', subject: 'The plan', body: 'The plan for Friday is attached.' };
let made = 0;

/** A helper whose mail channel is granted for everyone (`all`) or only for the owner (`owner`). */
function helper(id: string, email: 'all' | 'owner'): void {
  mockDb.current!.prepare(`INSERT INTO agents (id, name, status, classification, session_started_at) VALUES (?, ?, 'idle', 'apprentice', '1970-01-01')`).run(id, id);
  const grants = deriveLegacyGrants(id);
  grants.channels = { ...grants.channels, master: true, email };
  mockDb.current!.prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants }), id);
  forgetAccessGrants();
}

/** One call through the gates: the refusal's words, or null when the call goes. */
function gate(agentId: string, name: string, args: Record<string, unknown>, seen = new Set<string>()): string | null {
  const state = initState({ agentId, turnNumber: 1, lastUserMessageContent: null } as never);
  return runRefusalGates(state as never, { id: `c-${made += 1}`, name, arguments: args } as never,
    { agentId, turnNumber: 1, turnCtx: { refusedOnceSigs: seen }, result: { toolCalls: [] } } as never).refusal?.content ?? null;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  helper(HELPER, 'all');
});

describe('a new mail to someone on no list is read once before it goes', () => {
  it('a helper: a new mail to an unknown address is held with the checklist; the same call, and a changed mail to the same person, then go', () => {
    const seen = new Set<string>();
    expect(gate(HELPER, 'gmail_send', MAIL, seen)).toBe("[Engine: nothing ran] Not sent. This mail goes to stranger@example.com, who is on none of the Dojo's "
      + 'approved lists, so read it once as they will before it goes: every name, date, time, number and amount in it comes from a message or tool '
      + 'result you can point to; it promises nothing the owner has not agreed to; every attachment it mentions is attached. Change what is wrong and '
      + 'send it. If it should go as it is, repeat the exact same call now and it will go.');
    expect(gate(HELPER, 'gmail_send', MAIL, seen)).toBeNull();
    expect(gate(HELPER, 'gmail_send', { ...MAIL, body: 'The plan for Saturday is attached.' }, seen)).toBeNull();
  });

  it('the main agent: a new mail to an unknown address goes at once', () => {
    expect(gate(MAIN, 'gmail_send', MAIL)).toBeNull();
  });

  it('a helper: a mail to someone on a mailbox list, or to the owner, goes at once', () => {
    const db = mockDb.current!;
    db.prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES ('g-user', 'user', 0, 'owner@example.com', 1)").run();
    db.prepare("INSERT INTO google_accounts (id, kind, position, email, connected) VALUES ('g-agent', 'agent', 1, 'agent@example.com', 1)").run();
    db.prepare(`INSERT OR REPLACE INTO config (key, value, updated_at) VALUES ('gmail_approved_senders_g-agent', ?, datetime('now'))`)
      .run(JSON.stringify([{ address: 'friend@example.com', name: 'Friend' }]));
    expect(gate(HELPER, 'gmail_send', { ...MAIL, to: 'friend@example.com' })).toBeNull();
    expect(gate(HELPER, 'gmail_send', { ...MAIL, to: 'owner@example.com' })).toBeNull();
    expect(gate(HELPER, 'gmail_send', { ...MAIL, to: 'friend@example.com, stranger@example.com' })).toContain('This mail goes to stranger@example.com, who is on none');
  });

  it('a helper: a reply is never held', () => {
    expect(gate(HELPER, 'gmail_reply', { message_id: 'm-1', body: 'Thank you, Friday works.' })).toBeNull();
  });

  it("a helper: a mail from the owner's account with an unknown address on the copy line is held", () => {
    expect(gate(HELPER, 'user_outlook_send', { ...MAIL, to: 'Stranger <stranger@example.com>', cc: 'Second <second@example.com>' }))
      .toContain('This mail goes to second@example.com, stranger@example.com, who are on none');
  });

  it('a helper whose mail grant reaches only the owner is not held (its grant refuses the mail later)', () => {
    helper('owner-only-helper', 'owner');
    expect(gate('owner-only-helper', 'gmail_send', MAIL)).toBeNull();
  });
});
