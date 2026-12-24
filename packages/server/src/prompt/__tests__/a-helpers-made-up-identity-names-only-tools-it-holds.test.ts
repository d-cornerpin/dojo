// A helper with no charter reads a made-up identity that names send_to_agent and complete_task only when it holds them.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import type { ToolDefinition } from '../../agent/tools/types.js';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-helper-made-up-identity');
  return { homeDir: (): string => dir, dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs) };
});
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

// The one input that moves between cases: the helper's tool surface.
const surface = { tools: [] as ToolDefinition[] };
vi.mock('../../agent/tools/surface.js', () => ({ getFilteredTools: () => surface.tools }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { getSoulContent } from '../assembler.js';

const HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-helper-made-up-identity');
const hold = (...names: string[]): void => {
  surface.tools = names.map((name) => ({ name, description: name, input_schema: { type: 'object', properties: {}, required: [] } }));
};

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'prompts'), { recursive: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  mockDb.current = new Database(':memory:');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'main-agent')").run();
  clearPlatformConfigCache();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('main-agent', 'Main', 'idle', 'sensei')").run();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('courier', 'Courier', 'idle', 'apprentice')").run();
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(HOME, { recursive: true, force: true });
  clearPlatformConfigCache();
});

describe("a helper's made-up identity names only tools it holds", () => {
  it('a helper holding neither tool reads neither name, and still reads who is who', () => {
    hold('web_search');
    const own = getSoulContent('courier').split("# Owner's standing rules")[0];
    expect(own).not.toContain('send_to_agent');
    expect(own).not.toContain('complete_task');
    expect(own).toContain('You are **Courier**');
    expect(own).toContain('Your agent ID is `courier`');
    expect(own).toContain('is the Dojo Master');
    expect(own).toContain('is the project manager');
  });

  it('a helper holding both reads both names', () => {
    hold('send_to_agent', 'complete_task');
    const own = getSoulContent('courier');
    expect(own).toContain('`send_to_agent`');
    expect(own).toContain('`complete_task`');
  });
});
