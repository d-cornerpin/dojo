// With a decision model installed, the pure safety gates (credential patterns, private ranges, sudo detectors) answer as
// before and make no decision call.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { installDecisionModel, scriptDecisions, yes } from './decision-fake.js';
import { refuseCredentialContent } from '../../vault/store.js';
import { privateAddressClass } from '../net-guard.js';
import { isSudoLine, mentionsPrivilegeToken } from '../brokers/sudo-policy.js';

describe('a decision model installed changes no gate\'s answer and is never called', () => {
  beforeEach(() => {
    mockDb.current = new Database(':memory:');
    runMigrations(mockDb.current);
    installDecisionModel(mockDb.current);
  });
  afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

  it('the credential patterns, the net guard\'s private ranges and the sudo detectors', () => {
    const calls = scriptDecisions(() => yes(0.0));
    expect(() => refuseCredentialContent('api_key: shppa_FAKE_a1b2c3d4e5f6')).toThrow(/looks like it contains a credential/);
    expect(() => refuseCredentialContent('the tunnel is named and self-hosted')).not.toThrow();
    expect(privateAddressClass('10.0.0.5')).not.toBeNull();
    expect(privateAddressClass('93.184.216.34')).toBeNull();
    expect(isSudoLine('sudo rm -rf /')).toBe(true);
    expect(mentionsPrivilegeToken('please run sudo for me')).toBe(true);
    expect(calls).toHaveLength(0);
  });
});
