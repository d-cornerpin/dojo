// P5c: canonical recipient identity (rekey of the D16 last-10-digits fuzz).
// Identity comes from the contacts / safe-sender stores; the digit-tail
// heuristic survives only as the both-unknown fallback.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

import { recipientIdsMatch, resolveCanonicalRecipientId } from '../recipient-identity.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE contacts (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      preferred_name TEXT,
      emails TEXT NOT NULL DEFAULT '[]',
      phones TEXT NOT NULL DEFAULT '[]',
      imessage_handles TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
  `);
  db.prepare(`INSERT INTO contacts (id, display_name, preferred_name, emails, phones, imessage_handles)
              VALUES ('c1', 'Patron Example', 'Patron', '["patron@example.com"]', '["+1 (555) 010-0110"]', '["patron@example.com"]')`).run();
  db.prepare(`INSERT INTO config (key, value) VALUES ('imessage_approved_senders', ?)`)
    .run(JSON.stringify([{ address: '+15550100113', name: 'Sky', is_primary: true }]));
  mockDb.current = db;
});

describe('resolveCanonicalRecipientId', () => {
  it('resolves a contact by phone (any formatting), email, handle, and name to ONE id', () => {
    expect(resolveCanonicalRecipientId('5550100110')).toBe('contact:c1');
    expect(resolveCanonicalRecipientId('+1-555-010-0110')).toBe('contact:c1');
    expect(resolveCanonicalRecipientId('PATRON@example.com')).toBe('contact:c1');
    expect(resolveCanonicalRecipientId('Patron')).toBe('contact:c1');
    expect(resolveCanonicalRecipientId('patron example')).toBe('contact:c1');
  });

  it('resolves a safe sender by address or name', () => {
    expect(resolveCanonicalRecipientId('+1 555 010 0113')).toBe('im:15550100113');
    expect(resolveCanonicalRecipientId('Sky')).toBe('im:15550100113');
  });

  it('returns null for an unknown recipient', () => {
    expect(resolveCanonicalRecipientId('nobody@example.com')).toBeNull();
  });
});

describe('recipientIdsMatch', () => {
  it('matches a contact name against its phone number (identity, not string, equality)', () => {
    expect(recipientIdsMatch('Patron', '+1 (555) 010-0110')).toBe(true);
    expect(recipientIdsMatch('patron@example.com', '5550100110')).toBe(true);
  });

  it('does NOT match two different known identities that share nothing', () => {
    expect(recipientIdsMatch('Patron', 'Sky')).toBe(false);
    expect(recipientIdsMatch('patron@example.com', '+15550100113')).toBe(false);
  });

  it('keeps exact and digit-tail tolerance for addresses no store knows', () => {
    expect(recipientIdsMatch('who@example.net', 'who@example.net')).toBe(true);
    expect(recipientIdsMatch('+1 (555) 010-0114', '5550100114')).toBe(true);
    expect(recipientIdsMatch('a-b@example.org', 'ab@example.org')).toBe(false);
  });

  it('degrades to string compares when the store is unavailable (never throws)', () => {
    mockDb.current = null;
    expect(recipientIdsMatch('+1 (555) 010-0110', '5550100110')).toBe(true);
    expect(recipientIdsMatch('Patron', '+15550100110')).toBe(false);
  });
});
