// A provider outage is three agents whose errors are the provider's fault (5xx, overloaded, network), read
// from the words of each error, so a number inside another error does not count.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { compileDiagnosticReport } from '../diagnostic.js';

const threeFail = (error: string): boolean => {
  mockDb.current!.prepare("UPDATE agents SET last_error = ?, last_error_at = datetime('now')").run(error);
  return compileDiagnosticReport().items.some((i) => i.code === 'PROVIDER_OUTAGE_PATTERN');
};

beforeEach(() => {
  const d = new Database(':memory:');
  mockDb.current = d;
  runMigrations();
  d.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  d.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '[]', 200000, 1)").run();
  d.prepare("INSERT INTO agents (id, name, status, model_id) VALUES ('a', 'A', 'error', 'm'), ('b', 'B', 'error', 'm'), ('c', 'C', 'error', 'm')").run();
});

describe('what counts toward a provider outage', () => {
  it('server errors do; a request that was too long does not', () => {
    expect(threeFail('400 invalid_request_error: 150000 tokens is over the context length')).toBe(false);
    expect(threeFail('502 Bad Gateway')).toBe(true);
  });
});
