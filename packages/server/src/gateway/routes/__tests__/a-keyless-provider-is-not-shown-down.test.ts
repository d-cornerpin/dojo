// The provider health list: a provider that needs no key (a keyless server, the Claude subscription) is
// healthy without one; a provider that needs a key and has none is not.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../../config/loader.js')>()),
  getProviderCredential: () => null,
}));

import { runMigrations } from '../../../db/migrations.js';
import { servicesRouter } from '../services.js';

beforeEach(() => {
  const db = new Database(':memory:');
  h.db = db;
  runMigrations();
  const add = db.prepare(`INSERT INTO providers (id, name, type, auth_type, created_at, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`);
  add.run('local', 'Local server', 'openai-compatible', 'none');
  add.run('claude', 'Claude subscription', 'anthropic', 'agent-sdk');
  add.run('keyed', 'Keyed service', 'openai', 'api_key');
});

describe('GET /providers/health', () => {
  it('asks a key only of a provider that needs one', async () => {
    const body = (await (await servicesRouter.request('/providers/health')).json()) as {
      data: Array<{ id: string; healthy: boolean; error?: string }>;
    };
    const by = Object.fromEntries(body.data.map((p) => [p.id, [p.healthy, p.error]]));
    expect(by).toEqual({
      local: [true, undefined],
      claude: [true, undefined],
      keyed: [false, 'No API key configured'],
    });
  });
});
