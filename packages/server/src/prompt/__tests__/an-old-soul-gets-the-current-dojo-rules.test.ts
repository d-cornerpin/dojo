// A main agent set up on an older version keeps its soul exactly as written, and still reads the
// Dojo's current rules, because those rules come from the engine's own block, never from the soul.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { ToolDefinition } from '../../agent/tools/types.js';
import { homeDir } from '../../home.js';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
}));

vi.mock('../../config/platform.js', () => ({
  isPrimaryAgent: (id: string) => id === 'primary',
  isPMAgent: () => false,
  isTrainerAgent: () => false,
  isHealerAgent: () => false,
  isDreamerAgent: () => false,
  getOwnerName: () => 'TestUser',
  getPrimaryAgentId: () => 'primary',
  getPrimaryAgentName: () => 'Primary',
  getPMAgentId: () => 'pm',
  getPMAgentName: () => 'PM',
  getTrainerAgentId: () => 'trainer',
  getTrainerAgentName: () => 'Trainer',
  getHealerAgentId: () => 'healer',
  getHealerAgentName: () => 'Healer',
}));
vi.mock('../../google/auth.js', () => ({ getAgentGoogleAccessLevel: () => 'none' }));
vi.mock('../../microsoft/auth.js', () => ({
  getAgentMicrosoftAccessLevel: () => 'none',
  getMsAccountType: () => 'msa',
  getMicrosoftWorkspaceConfig: () => ({ accountEmail: '' }),
}));

const tool = (name: string): ToolDefinition => ({
  name, description: name, input_schema: { type: 'object', properties: {}, required: [] },
});
vi.mock('../../agent/tools/surface.js', () => ({
  getFilteredTools: () => [tool('exec'), tool('credential_add'), tool('vault_remember'), tool('spawn_agent')],
}));

import { assembleSystemFromRegistry, buildAssemblyContext } from '../registry/assembler.js';

// A soul written by an older setup: an old capability list, no credentials rule, the owner's own lines.
const OLD_SOUL = `# Primary

You are Primary. You like short answers and dry jokes.

## Capabilities
- You can execute shell commands.
- You can run administrator (sudo) commands; the box's policy decides whether each one runs immediately or is held for the owner's approval.

## Rules
- Always cc the shop email on invoices.
`;

const soulPath = (): string => path.join(homeDir(), '.dojo', 'prompts', 'SOUL.md');

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, classification TEXT, group_id TEXT,
    parent_agent TEXT, status TEXT, charter TEXT, tools_policy TEXT NOT NULL DEFAULT '{}', config TEXT NOT NULL DEFAULT '{}')`);
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('primary', 'Primary', 'idle', 'sensei')").run();
  mockDb.current = db;
  fs.mkdirSync(path.dirname(soulPath()), { recursive: true });
  fs.writeFileSync(soulPath(), OLD_SOUL, 'utf-8');
});

describe('an old soul gets the current Dojo rules', () => {
  it('the soul reaches the model exactly as he left it, and the file is never rewritten', () => {
    const prompt = assembleSystemFromRegistry(buildAssemblyContext('primary', 'test-model')).text;
    expect(prompt).toContain(OLD_SOUL.trim());
    expect(fs.readFileSync(soulPath(), 'utf-8')).toBe(OLD_SOUL);
  });

  it('the Dojo block tells it the Mac is its own and where secrets go, though the soul says neither', () => {
    const prompt = assembleSystemFromRegistry(buildAssemblyContext('primary', 'test-model')).text;
    expect(prompt).toContain('This Mac is yours to use');
    expect(prompt).toContain('`credential_add`');
    expect(prompt).toContain('`[no-reply]`');
  });
});
