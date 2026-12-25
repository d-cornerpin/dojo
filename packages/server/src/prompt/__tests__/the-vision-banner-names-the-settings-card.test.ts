// The vision banner for a text-only model with no fallback tells the agent where the owner can fix it.
// The text it shows must read exactly `(Settings → Models → Fallback vision model)` and
// `(Settings → Models)`, driven through the assembler's exported banner renderer.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, model_id TEXT);
    CREATE TABLE models (
      id TEXT PRIMARY KEY, provider_id TEXT, api_model_id TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1, capabilities TEXT
    );
    CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE providers (id TEXT PRIMARY KEY, auth_type TEXT);
  `);
  // One agent whose stored model is text-only, and no configured fallback vision model.
  db.prepare(
    `INSERT INTO models (id, provider_id, api_model_id, is_enabled, capabilities) VALUES ('text-only', 'p1', 'text-only-api', 1, '["tools"]')`
  ).run();
  db.prepare(`INSERT INTO agents (id, model_id) VALUES ('bot', 'text-only')`).run();
  mockDb.current = db;
});

import { renderVisionCapBanner } from '../assembler.js';

describe('the vision banner names the settings card', () => {
  it('names the fallback card and the models tab exactly when nothing can see', () => {
    const banner = renderVisionCapBanner('bot', 'text-only');
    expect(banner).toContain('(Settings → Models → Fallback vision model)');
    expect(banner).toContain('(Settings → Models)');
  });
});
