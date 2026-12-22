// The return recap the owner reads words its time as a person reads a clock: no offset, no zero-padded hour.

// The renderer formats in the box's local zone, so the pinned case needs a fixed zone set before import.
process.env.TZ = 'America/New_York';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { recapSince } from '../recap.js';
import { sqlTime } from '../../inspect/__tests__/seed.js';

const WORKER = 'agent-worker';

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
});

describe('the return recap reads plain local time', () => {
  it('says "Since 1:57 PM", the clock a person reads, with no offset and no zero-padded hour', () => {
    // Today's 1:57 PM on the machine's own clock: the same-day rule leaves the time alone.
    const today = new Date();
    const since = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 13, 57).getTime();
    db.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens,
        cost_usd, created_at)
      VALUES ('c-1', ?, 'm-1', 'p-1', 10, 20, 0.30, ?)`).run(WORKER, sqlTime(since));
    const words = recapSince(since);
    expect(words).toMatch(/^Since 1:57 PM/);
    expect(words).not.toContain('UTC');
    expect(words).not.toMatch(/\b0\d:\d{2} [AP]M/);
  });
});
