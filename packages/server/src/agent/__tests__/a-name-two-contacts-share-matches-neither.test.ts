// Two contacts who go by the same name: the name alone cannot say which one is meant, so it matches
// neither of them. A name only one contact has still matches that contact.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current! }));

import { recipientIdsMatch, resolveCanonicalRecipientId } from '../recipient-identity.js';

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE contacts (
      id TEXT PRIMARY KEY, display_name TEXT NOT NULL, preferred_name TEXT,
      emails TEXT NOT NULL DEFAULT '[]', phones TEXT NOT NULL DEFAULT '[]', imessage_handles TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
  `);
  const add = db.prepare('INSERT INTO contacts (id, display_name, preferred_name, phones) VALUES (?, ?, ?, ?)');
  add.run('c1', 'Tutor One', 'Tutor', '["+1 404 555 0100"]');
  add.run('c2', 'Tutor Two', 'Tutor', '["+1 909 555 0100"]');
  add.run('c3', 'Surveyor Example', 'Surveyor', '["+1 303 555 0101"]');
  mockDb.current = db;
});

describe('a name two contacts share', () => {
  it('matches neither contact', () => {
    expect(recipientIdsMatch('Tutor', '+14045550100')).toBe(false);
    expect(recipientIdsMatch('Tutor', '+19095550100')).toBe(false);
  });

  it('resolves to no identity', () => {
    expect(resolveCanonicalRecipientId('Tutor')).toBeNull();
  });

  it('leaves a name one contact has, and every address, matching as before', () => {
    expect(recipientIdsMatch('Surveyor', '+13035550101')).toBe(true);
    expect(recipientIdsMatch('Tutor One', '+1 (404) 555-0100')).toBe(true);
    expect(recipientIdsMatch('+1 909 555 0100', '9095550100')).toBe(true);
  });
});
