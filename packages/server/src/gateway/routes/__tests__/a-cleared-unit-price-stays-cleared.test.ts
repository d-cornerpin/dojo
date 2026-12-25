// A price per megapixel that the owner erased is unknown afterwards: the price the model was added with does not
// come back.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '' }));
vi.mock('../../ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { configRouter } from '../config.js';
import { clipCharge } from '../../../costs/tracker.js';

describe('PUT /models/:id/pricing with a blank unit price', () => {
  it('leaves the model with no price, though it was added with one', async () => {
    const db = new Database(':memory:');
    h.db = db;
    runMigrations();
    db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p1', 'Pictures', 'openai-compatible', 'api_key')").run();
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, pricing_unit, cost_per_unit, cost_per_megapixel)
      VALUES ('m1', 'p1', 'Painter', 'painter', '["image_generation"]', 'megapixel', 1, 1)`).run();
    const save = async (costPerUnit: number | null): Promise<unknown> => {
      const res = await configRouter.request('/models/m1/pricing', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ costPerUnit }),
      });
      return ((await res.json()) as { data: { costPerUnit: number | null } }).data.costPerUnit;
    };
    expect(await save(2)).toBe(2);
    expect(await save(null)).toBeNull();
    expect(clipCharge('m1', 10).costUsd).toBeNull();   // the ledger reads it the same way
  });
});
