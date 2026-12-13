// The first helper an agent makes and the first technique saved each tell the owner a tip, once; an agent the
// dashboard inserts itself tells none.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
const frames = vi.hoisted(() => [] as Array<{ error?: string; cardKey?: string }>);
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: object) => { frames.push(f); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/resource-monitor.js', () => ({ canSpawnAgent: () => ({ allowed: true }) }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {}, getAgentUptime: () => 0 }), stopAgent: vi.fn() }));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<typeof import('../../config/platform.js')>()), isPrimaryAgent: (id: string) => id === 'main', getPrimaryAgentId: () => 'main',
}));
vi.mock('../../memory/embeddings.js', () => ({ refreshEmbedding: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { spawnAgent } from '../../agent/spawner.js';
import { TECHNIQUES_DIR } from '../../techniques/store.js';
import { executeSaveTechnique } from '../../techniques/tools.js';
import { createTechnique } from '../../techniques/store.js';

const tips = (key: string) => frames.filter((f) => f.cardKey === key);
let tmp: string;
const made: string[] = [];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-tips-'));
  mockDb.current = new Database(path.join(tmp, 'dojo.db'));
  runMigrations(mockDb.current);
  fs.mkdirSync(TECHNIQUES_DIR, { recursive: true });
  mockDb.current.prepare("INSERT INTO providers (id, name, type, auth_type, is_validated) VALUES ('cloud', 'Cloud', 'anthropic', 'api_key', 1)").run();
  mockDb.current.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m', 'cloud', 'M', 'm', '["chat","tools"]', 128000, 1)`).run();
  mockDb.current.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('main', 'Main', 'm', 'idle', '{}')").run();
  frames.length = 0;
});
afterEach(() => {
  mockDb.current?.close();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

const technique = (name: string) => {
  executeSaveTechnique('main', 'Main', 'sensei', { name, display_name: name, description: 'd', instructions: '# T\nbody' });
  made.push(path.join(TECHNIQUES_DIR, name));
};

describe('the first helper and the first technique', () => {
  it('the first spawned helper gives one tip naming it; the second gives none', async () => {
    await spawnAgent({ parentId: 'main', name: 'Clerk', systemPrompt: 'File receipts.' });
    await spawnAgent({ parentId: 'main', name: 'Sorter', systemPrompt: 'Sort files.' });
    expect(tips('tip:helper')).toHaveLength(1);
    expect(tips('tip:helper')[0].error).toContain('Clerk');
  });

  it('the first saved technique gives one tip naming it; the second gives none', () => {
    technique('tip-weekly-review');
    technique('tip-monthly-review');
    expect(tips('tip:technique')).toHaveLength(1);
    expect(tips('tip:technique')[0].error).toContain('tip-weekly-review');
  });

  it('a technique created without an agent gives no tip', () => {
    const t = createTechnique({ name: 'starter', displayName: 'Starter', description: 'd', instructions: '# T\nbody', authorAgentName: 'Dojo' });
    made.push(t.directoryPath);
    expect(tips('tip:technique')).toHaveLength(0);
  });

  it('an agent inserted straight into the table gives no tip', () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('own', 'Own', 'm', 'idle', '{}')").run();
    expect(tips('tip:helper')).toHaveLength(0);
  });
});
