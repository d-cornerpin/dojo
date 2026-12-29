// The main agent and a helper start with list_techniques loaded, so a search takes one call.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, getDbPath: () => ':memory:', closeDb: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { getAgentAlwaysLoadedTools } from '../../tools/tool-docs.js';

beforeEach(() => {
  env.db = new Database(':memory:');
  runMigrations(env.db as Database.Database);
  const db = env.db as Database.Database;
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-main', 'main', 'idle', '{}', 'sensei')").run();
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main')").run();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('agent-helper', 'helper', 'idle', '{}', 'apprentice')").run();
  clearPlatformConfigCache();
});

describe('an agent has the technique search at hand', () => {
  it.each(['agent-main', 'agent-helper'])('%s', (id) => {
    expect(getAgentAlwaysLoadedTools(id)).toContain('list_techniques');
  });
});
