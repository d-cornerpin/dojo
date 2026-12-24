// Upgrading marks stored Claude 5 and GPT-5 models as thinking, and takes the guessed price off the Claude
// subscription's rows while keeping one the owner typed.
import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn() }));

import { runMigrations, readMigrationFile, migrationFileNames } from '../migrations.js';

afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the upgrade', () => {
  it('corrects the stored abilities and subscription prices', () => {
    const db = new Database(':memory:');
    mockDb.current = db;
    runMigrations();
    db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('a', 'A', 'anthropic', 'api_key')").run();
    const add = db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, input_cost_per_m, output_cost_per_m, price_set_by_owner) VALUES (?, 'a', 'M', ?, '[\"tools\",\"vision\"]', 15, 75, ?)");
    add.run('five', 'claude-opus-5-6', 0);
    add.run('old', 'claude-3-5-sonnet', 0);
    add.run('opus', 'opus', 0);
    add.run('typed', 'opus', 1);

    db.exec(readMigrationFile(migrationFileNames().find((f) => f.includes('claude_5_and_gpt_5'))!));

    expect(db.prepare("SELECT id, capabilities AS caps, input_cost_per_m AS ci FROM models WHERE provider_id = 'a' ORDER BY id").all()).toEqual([
      { id: 'five', caps: '["tools","vision","thinking"]', ci: 15 },
      { id: 'old', caps: '["tools","vision"]', ci: 15 },
      { id: 'opus', caps: '["tools","vision"]', ci: null },
      { id: 'typed', caps: '["tools","vision"]', ci: 15 },
    ]);
  });
});
