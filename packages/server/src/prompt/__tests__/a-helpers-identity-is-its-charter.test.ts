// A helper's identity is the charter on its own row, never a system message. The update fills an old helper's charter
// once. The Dreamer's identity is a file, like the other service agents'.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import realOs from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-helper-charter');
  return { homeDir: (): string => dir, dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs) };
});
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations, migrationFileNames } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { getSoulContent, readPlatformTemplate } from '../assembler.js';
import { writeAgentPromptSurface } from '../agent-prompt-surface.js';

const HOME = path.join((process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir()), 'dojo-helper-charter');
const ERROR_NOTE = '[System (platform error): the model call failed and was tried again]';
const CHARTER = 'You are Ledger, a worker that reconciles the north dock manifests line by line.';
const db = (): Database.Database => mockDb.current!;
let n = 0;
function agent(id: string, name: string, charter: string | null = null): void {
  db().prepare("INSERT INTO agents (id, name, status, classification, charter) VALUES (?, ?, 'idle', 'apprentice', ?)").run(id, name, charter);
}
function system(agentId: string, content: string): void {
  insertMessage({ id: `sys-${++n}`, agentId, role: 'system', content });
}
const charterOf = (id: string): string | null =>
  (db().prepare('SELECT charter FROM agents WHERE id = ?').get(id) as { charter: string | null }).charter;

beforeEach(() => {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'prompts'), { recursive: true });
  fs.mkdirSync(path.join(HOME, '.dojo', 'logs'), { recursive: true });
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'main-agent')").run();
  clearPlatformConfigCache();
  agent('main-agent', 'Main');
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(HOME, { recursive: true, force: true });
  clearPlatformConfigCache();
});

describe("a helper's identity is its charter", () => {
  it("the update fills an old helper's charter from its own plain system row, past an engine error note", () => {
    const step = migrationFileNames().find((f) => f.includes('helper_charter_fill'));
    expect(step).toBeDefined();
    agent('ledger', 'Ledger');
    system('ledger', ERROR_NOTE);
    system('ledger', CHARTER);
    agent('ended', 'Ended');
    db().prepare("UPDATE agents SET status = 'terminated' WHERE id = 'ended'").run();
    system('ended', CHARTER);
    agent('kept', 'Kept', 'Its own charter.');
    system('kept', CHARTER);
    agent('dreamer', 'Dreamer');
    system('dreamer', 'You are the Dreamer of an older version.');
    db().prepare('DELETE FROM _migrations WHERE name = ?').run(step);
    runMigrations();
    expect(charterOf('ledger')).toBe(CHARTER);
    expect(charterOf('ended')).toBeNull();
    expect(charterOf('kept')).toBe('Its own charter.');
    expect(charterOf('dreamer')).toBeNull();
  });

  it('a helper with a charter reads it, whatever system message sits before it', () => {
    agent('ledger', 'Ledger', CHARTER);
    system('ledger', ERROR_NOTE);
    const soul = getSoulContent('ledger');
    expect(soul).toContain(CHARTER);
    expect(soul).not.toContain('platform error');
  });

  it('a helper with no charter reads the plain made-up identity, never an engine error note', () => {
    agent('courier', 'Courier');
    system('courier', ERROR_NOTE);
    const soul = getSoulContent('courier');
    expect(soul).toContain('You are **Courier**');
    expect(soul).not.toContain('platform error');
  });

  it('the Dreamer, with no system message and no charter, reads its shipped instructions', () => {
    agent('dreamer', 'Dreamer');
    const shipped = readPlatformTemplate('DREAMER-SOUL.md');
    expect(shipped).toBeTruthy();
    expect(getSoulContent('dreamer')).toBe(shipped);
  });

  it("the owner's edit of the Dreamer's instructions is what the Dreamer reads", () => {
    agent('dreamer', 'Dreamer');
    writeAgentPromptSurface('dreamer', 'Curate with care.\n');
    expect(getSoulContent('dreamer')).toBe('Curate with care.\n');
  });
});
