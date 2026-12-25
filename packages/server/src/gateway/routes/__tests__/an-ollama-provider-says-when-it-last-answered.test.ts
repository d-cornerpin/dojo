// The provider health list says when an Ollama provider last answered and how often it failed, as for the others.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../services/ollama.js', async (orig) => ({
  ...(await orig<typeof import('../../../services/ollama.js')>()),
  checkOllamaHealth: async () => true,
}));

import { runMigrations } from '../../../db/migrations.js';
import { servicesRouter, recordProviderSuccess } from '../services.js';

describe('GET /providers/health', () => {
  it('sends the last success of an Ollama provider', async () => {
    const db = new Database(':memory:');
    h.db = db;
    runMigrations();
    db.prepare(`INSERT INTO providers (id, name, type, auth_type, created_at, updated_at)
      VALUES ('home', 'Home Ollama', 'ollama', 'none', datetime('now'), datetime('now'))`).run();
    const read = async () => ((await (await servicesRouter.request('/providers/health')).json()) as {
      data: Array<{ lastSuccess: string | null; errorCount: number }>;
    }).data[0];
    expect(await read()).toMatchObject({ lastSuccess: null, errorCount: 0 });
    recordProviderSuccess('home');
    expect((await read()).lastSuccess).not.toBeNull();
  });
});
