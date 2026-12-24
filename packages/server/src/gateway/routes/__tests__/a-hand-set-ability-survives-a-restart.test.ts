// Abilities the owner set on the Models page are the same words the start-up probe accepts, so they are
// still there after a restart. The Dojo's own decision model cannot be changed there.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));

import { runMigrations } from '../../../db/migrations.js';
import { modelSettingsRouter } from '../model-settings.js';
import { backfillEmptyCapabilities } from '../../../services/capabilities.js';
import { STANDARD_DECISION_MODEL } from '../../../services/local-standard.js';

const tick = (id: string) => modelSettingsRouter.request(`/models/${encodeURIComponent(id)}/capabilities`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ capabilities: ['text', 'tools'] }),
});
const stored = (id: string) => (mockDb.current!.prepare('SELECT capabilities AS c FROM models WHERE id = ?').get(id) as { c: string }).c;
const model = (id: string) => mockDb.current!.prepare(
  "INSERT INTO models (id, provider_id, name, api_model_id, capabilities) VALUES (?, 'p', 'M', 'claude-opus-4-6', '[\"decision\"]')",
).run(id);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('abilities set by hand', () => {
  it('are kept by the start-up probe', async () => {
    model('m');
    await tick('m');
    await backfillEmptyCapabilities();
    expect(stored('m')).toBe('["text","tools"]');
  });

  it('cannot be set on the decision model, which keeps its mark', async () => {
    mockDb.current!.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('own', 'Ollama', 'ollama', 'http://localhost:11434', 'none')").run();
    mockDb.current!.prepare(
      "INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled) VALUES ('dec', 'own', 'D', ?, '[\"decision\"]', 1)",
    ).run(STANDARD_DECISION_MODEL.tag);
    expect((await tick('dec')).status).toBe(409);
    expect(stored('dec')).toBe('["decision"]');
  });
});
