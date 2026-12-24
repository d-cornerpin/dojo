// A provider that has no API key by design raises no card to re-enter one; a Claude subscription asks for a sign-in.
import { describe, it, expect, vi } from 'vitest';
import type Database from 'better-sqlite3';

let db: Database.Database;
vi.mock('../../db/connection.js', () => ({ getDb: () => db }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../config/loader.js', () => ({ getProviderCredential: () => null }));

import { boxAfterAnImport, CONTENTS } from './a-box-after-an-import.js';
import { runPostMigrationChecks } from '../checks.js';

describe('the provider cards after an import', () => {
  it('ask only for a key that a provider uses', async () => {
    db = boxAfterAnImport();
    const put = db.prepare('INSERT INTO providers VALUES (?, ?, ?, ?)');
    put.run('a', 'Local server', 'openai', 'none');
    put.run('b', 'Claude', 'anthropic', 'agent-sdk');
    put.run('c', 'Models at home', 'ollama', 'none');
    put.run('d', 'Keyed', 'openai', 'api_key');
    const checks = await runPostMigrationChecks({ contents: { ...CONTENTS, providers: ['Local server', 'Claude', 'Models at home', 'Keyed'] } as never });

    expect(checks.filter((c) => c.category === 'action').map((c) => c.id)).toEqual(['provider-Claude', 'provider-Keyed']);
    expect(checks.find((c) => c.id === 'provider-Claude')).toMatchObject({ status: 'action_needed', label: expect.stringContaining('Sign in to Claude') });
    expect(checks.find((c) => c.id === 'provider-Claude')?.cta).toBeUndefined();
  });
});
