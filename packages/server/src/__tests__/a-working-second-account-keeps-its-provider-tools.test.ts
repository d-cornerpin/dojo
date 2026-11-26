// A provider's tools stay while any account of it is connected: a disconnected first account and a working
// second one still give the main agent the provider; no connected account at all gives none.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-second-account-test', 'dojo.db'),
  };
});

vi.mock('../agent/tool-config-generation.js', () => ({
  bumpToolConfigGeneration: vi.fn(),
}));

import { runMigrations } from '../db/migrations.js';
import { insertGoogleAccount } from '../google/accounts.js';
import { insertMicrosoftAccount } from '../microsoft/accounts.js';
import { getAgentGoogleAccessLevel } from '../google/auth.js';
import { getAgentMicrosoftAccessLevel } from '../microsoft/auth.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('a working second account keeps its provider tools', () => {
  it('Google: first agent account down, second agent account connected', () => {
    insertGoogleAccount({ id: 'agent', kind: 'agent', position: 1, email: 'agent-one@example.test', enabled: false, connected: false });
    insertGoogleAccount({ id: 'g-agent-2', kind: 'agent', position: 2, email: 'agent-two@example.test', connected: true });
    expect(getAgentGoogleAccessLevel('a1', true, false)).toBe('full');
  });

  it('Google: first owner account down, second owner account connected', () => {
    insertGoogleAccount({ id: 'user', kind: 'user', position: 1, email: 'user-one@example.test', enabled: false, connected: false });
    insertGoogleAccount({ id: 'g-user-2', kind: 'user', position: 2, email: 'user-two@example.test', connected: true });
    expect(getAgentGoogleAccessLevel('a1', true, false)).toBe('full');
  });

  it('Google: no connected account gives none', () => {
    insertGoogleAccount({ id: 'agent', kind: 'agent', position: 1, email: 'agent-one@example.test', enabled: false, connected: false });
    expect(getAgentGoogleAccessLevel('a1', true, false)).toBe('none');
  });

  it('Microsoft: first agent account down, second agent account connected', () => {
    insertMicrosoftAccount({ id: 'agent', kind: 'agent', position: 1, email: 'ms-agent-one@example.test', enabled: false, connected: false });
    insertMicrosoftAccount({ id: 'm-agent-2', kind: 'agent', position: 2, email: 'ms-agent-two@example.test', connected: true });
    expect(getAgentMicrosoftAccessLevel('a1', true, false)).toBe('full');
  });
});
