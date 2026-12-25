// The boot's account seed copies an old `config` sign-in into an account row; the readable originals then go,
// so no plaintext duplicate stays and a removed account does not come back at the next start.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current! }));
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'legacy-signin-'));
vi.stubEnv('DOJO_HOME', home);

const { runMigrations } = await import('../../db/migrations.js');
const { seedGoogleAccountsFromConfig, getGoogleAccount, deleteGoogleAccount } = await import('../../google/accounts.js');
const { sealWorkspaceTokensAtRest } = await import('../seal-existing.js');

const set = (key: string, value: string): void => {
  mockDb.current!.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(key, value);
};
const left = (): string[] =>
  (mockDb.current!.prepare("SELECT key FROM config WHERE key LIKE 'gws%' OR key LIKE 'ms%' ORDER BY key").all() as Array<{ key: string }>).map((r) => r.key);
const boot = async (): Promise<void> => {
  seedGoogleAccountsFromConfig();
  await sealWorkspaceTokensAtRest();
};

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('an old sign-in copied into an account row leaves config', () => {
  it('clears the copied keys, keeps the only copy of an unseeded kind, and a removed account stays removed', async () => {
    set('gws_access_token', 'fixture-access');
    set('gws_refresh_token', 'fixture-refresh');
    set('gws_connected', 'true');
    set('gws_account_email', 'agent@example.com');
    set('ms_refresh_token', 'fixture-ms-refresh'); // no Microsoft seed runs, so no row: the only copy

    await boot();

    expect(getGoogleAccount('agent')!.refreshToken).toBe('fixture-refresh');
    expect(left()).toEqual(['ms_refresh_token']);

    deleteGoogleAccount('agent');
    await boot();
    expect(getGoogleAccount('agent')).toBeNull();
  });
});
