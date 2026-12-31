// The model list says which rows are the Dojo's own pair, so the page offers no switch and no Delete on them.
import { it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));

import { runMigrations } from '../../../db/migrations.js';
import { STANDARD_DECISION_MODEL, STANDARD_WRITER_MODEL, ensureLocalOllamaProvider } from '../../../services/local-standard.js';
import { modelsRouter } from '../models.js';

it('marks the two standard rows and no other', async () => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const provider = ensureLocalOllamaProvider()!.id;
  const add = mockDb.current.prepare('INSERT INTO models (id, provider_id, name, api_model_id, is_enabled) VALUES (?, ?, ?, ?, 1)');
  add.run('decides', provider, 'Decides', STANDARD_DECISION_MODEL.tag);
  add.run('writes', provider, 'Writes', STANDARD_WRITER_MODEL.tag);
  add.run('mine', provider, 'Mine', 'llama3:8b');

  const body = await (await modelsRouter.request('/models')).json() as { data: Array<{ id: string; protected?: boolean }> };

  expect(Object.fromEntries(body.data.map((m) => [m.id, m.protected ?? false]))).toMatchObject({ decides: true, writes: true, mine: false });
  mockDb.current.close();
});
