// A replaced or deleted credential and the record saying so are written together: when the change does not happen,
// no record says the old value was destroyed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => h.db, closeDb: () => {}, getDbPath: () => '' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { addCredential, updateCredential, deleteCredentialByService, getCredentialByService } from '../store.js';

const db = (): Database.Database => h.db as Database.Database;
const records = (): number => (db().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE target LIKE 'credential_%'").get() as { n: number }).n;

beforeEach(() => {
  h.db = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, config) VALUES ('a1', 'A worker agent', 'idle', '{}')").run();
  addCredential('mail', { api_key: 'old-value' }, null, 'a1');
  db().exec(`CREATE TRIGGER no_upd BEFORE UPDATE OF encrypted_credentials ON agent_credentials BEGIN SELECT RAISE(ABORT, 'no'); END;
    CREATE TRIGGER no_del BEFORE DELETE ON agent_credentials BEGIN SELECT RAISE(ABORT, 'no'); END;`);
});

describe('a credential change that fails', () => {
  it('leaves no record of an overwrite or a delete, and keeps the old value', () => {
    expect(() => updateCredential('mail', { api_key: 'new-value' }, undefined, 'a1', { overwrite: true })).toThrow();
    expect(() => addCredential('mail', { api_key: 'new-value' }, null, 'a1', { overwrite: true })).toThrow();
    expect(() => deleteCredentialByService('mail', 'a1', { confirm: true })).toThrow();
    expect(records()).toBe(0);
    expect(getCredentialByService('mail', 'a1')?.credentials).toEqual({ api_key: 'old-value' });
  });

  it('control: a change that happens is recorded', () => {
    db().exec('DROP TRIGGER no_upd; DROP TRIGGER no_del;');
    updateCredential('mail', { api_key: 'new-value' }, undefined, 'a1', { overwrite: true });
    deleteCredentialByService('mail', 'a1', { confirm: true });
    expect(records()).toBe(2);
  });
});
