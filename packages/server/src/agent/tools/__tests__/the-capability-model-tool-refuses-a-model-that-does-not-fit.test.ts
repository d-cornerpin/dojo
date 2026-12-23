// The capability-model tool refuses to save a fallback vision model that cannot fit this Mac's
// memory, as the Settings route does; a model that fits is saved.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

const h = vi.hoisted(() => ({ db: null as unknown, file: '' }));
vi.mock('../../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => h.file,
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../local-model-fit.js', async (orig) => ({
  ...(await orig<typeof import('../../local-model-fit.js')>()),
  refuseUnfitLocalModel: async (id: string) => (id === 'm-big' ? 'This model needs more memory than this Mac has.' : null),
}));

import { runMigrations } from '../../../db/migrations.js';
import { platformHandlers } from '../cat/platform.js';
import { getConfiguredFallbackVisionModelId } from '../../../services/vision-model.js';

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare(`INSERT INTO providers (id, name, type, auth_type, is_validated, created_at, updated_at)
              VALUES ('prov', 'Prov', 'openai', 'api_key', 1, datetime('now'), datetime('now'))`).run();
  for (const id of ['m-big', 'm-ok']) {
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window,
                                    max_output_tokens, input_cost_per_m, output_cost_per_m, is_enabled,
                                    created_at, updated_at)
                VALUES (?, 'prov', ?, ?, '["text","vision"]', 65536, 8192, 0, 0, 1, datetime('now'), datetime('now'))`).run(id, id, id);
  }
});

afterEach(() => {
  db.close();
});

const call = async (modelId: string): Promise<{ content: string; isError: boolean }> =>
  platformHandlers.set_capability_model({
    agentId: 'a1', name: 'set_capability_model', args: { capability: 'vision', model_id: modelId }, callId: 'c',
    toolCall: { id: 'c', name: 'set_capability_model', input: { capability: 'vision', model_id: modelId } } as unknown as ToolCall,
  });

describe('the capability-model tool and a model that does not fit this Mac', () => {
  it('a fallback vision model too big for memory is refused and not saved', async () => {
    const out = await call('m-big');
    expect(out.isError).toBe(true);
    expect(out.content).toContain('This model needs more memory than this Mac has.');
    expect(getConfiguredFallbackVisionModelId()).toBeNull();
  });

  it('a fallback vision model that fits is saved', async () => {
    const out = await call('m-ok');
    expect(out.isError).toBe(false);
    expect(getConfiguredFallbackVisionModelId()).toBe('m-ok');
  });
});
