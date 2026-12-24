// A dead key is named by the provider of the model the turn dialled: a routed agent has no model of its own, and
// a call moved to another model failed there.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../healer/injury-recovery.js', () => ({ onAgentInjured: () => false }));

import { runMigrations } from '../../../db/migrations.js';
import { initState } from '../state.js';
import { recoverFromError } from '../recovery.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';

const AGENT = 'primary';

beforeEach(() => {
  const db = mockDb.current = new Database(':memory:');
  runMigrations();
  for (const [p, m] of [['Northwind', 'own'], ['Contoso', 'dialled']]) {
    db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES (?, ?, 'openai', 'api_key')").run(p, p);
    db.prepare('INSERT INTO models (id, provider_id, name, api_model_id, is_enabled) VALUES (?, ?, ?, ?, 1)').run(m, p, m, m);
  }
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

describe('the owner is told the provider the turn dialled', () => {
  it.each(['auto', 'own'])('an agent set to "%s" whose dialled model has a dead key', async (setting) => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, model_id, status) VALUES (?, 'Primary', ?, 'idle')").run(AGENT, setting);
    openTurnContext(AGENT).dialledModelId = 'dialled';
    await recoverFromError(initState({ agentId: AGENT, turnNumber: 1 } as unknown as Parameters<typeof initState>[0]), new Error('401 invalid api key'), { isUserFacingTurn: true });
    const said = (mockDb.current!.prepare("SELECT content FROM messages WHERE role = 'system'").all() as Array<{ content: string }>).map((r) => r.content).join('\n');
    expect(said).toContain('Contoso API key stopped working');
    expect(said).not.toContain('Northwind');
  });
});
