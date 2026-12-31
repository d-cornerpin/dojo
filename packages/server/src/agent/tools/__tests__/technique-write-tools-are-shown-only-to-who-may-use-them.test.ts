// The technique write tools are listed for the agents the technique door lets write, and for no other: the main
// agent and the Trainer, or any sensei while there is no live Trainer.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { getFilteredTools } from '../surface.js';

const WRITE_TOOLS = ['save_technique', 'publish_technique', 'update_technique', 'delete_technique', 'submit_technique_for_review'];
const db = (): Database.Database => mockDb.current as Database.Database;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const [k, v] of [['primary_agent_id', 'main-1'], ['trainer_agent_id', 'trainer-1'], ['pm_agent_id', 'pm-1'], ['healer_agent_id', 'healer-1'], ['dreamer_agent_id', 'dreamer-1']]) {
    db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(k, v);
  }
  for (const id of ['main-1', 'trainer-1', 'pm-1', 'healer-1', 'dreamer-1']) {
    db().prepare("INSERT INTO agents (id, name, status, classification) VALUES (?, ?, 'idle', 'sensei')").run(id, id);
  }
  clearPlatformConfigCache();
});

const shown = (id: string): string[] => getFilteredTools(id).map((t) => t.name).filter((n) => WRITE_TOOLS.includes(n)).sort();

describe('who is shown the technique write tools', () => {
  it('the main agent and the Trainer are, the other service agents are not', () => {
    for (const id of ['main-1', 'trainer-1']) expect(shown(id), id).toEqual([...WRITE_TOOLS].sort());
    for (const id of ['pm-1', 'healer-1', 'dreamer-1']) expect(shown(id), id).toEqual([]);
  });

  it('a sensei is shown them again once there is no live Trainer', () => {
    expect(shown('healer-1')).toEqual([]);
    db().prepare("UPDATE agents SET status = 'terminated' WHERE id = 'trainer-1'").run();
    expect(shown('healer-1')).toEqual([...WRITE_TOOLS].sort());
  });
});
