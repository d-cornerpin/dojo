// Only the main agent talks to the owner on his channels, so only its prompt carries the rules for
// that: how to write to him, the email, text and phone tags, and the orb mood. A helper keeps the
// inter-agent reply rule, which is how its answers reach the agent that asked.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolDefinition } from '../../agent/tools/types.js';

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
  getFilteredTools: () => [tool('send_to_agent'), tool('work_update'), tool('web_search')],
}));

import { assembleSystemFromRegistry, buildAssemblyContext } from '../registry/assembler.js';

const OWNER_CHANNEL_MARKS = ['## How You Communicate', 'GMAIL NOTIFICATION', 'SMS FROM', 'PHONE CALL FROM', '((mood:', '[SENT VIA IMESSAGE'];
const promptOf = (id: string): string => assembleSystemFromRegistry(buildAssemblyContext(id, 'test-model')).text;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, classification TEXT, group_id TEXT,
    parent_agent TEXT, status TEXT, charter TEXT, tools_policy TEXT NOT NULL DEFAULT '{}', config TEXT NOT NULL DEFAULT '{}')`);
  db.prepare("INSERT INTO agents (id, name, status, classification, parent_agent) VALUES ('helper', 'Helper', 'idle', 'apprentice', 'primary')").run();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('primary', 'Primary', 'idle', 'sensei')").run();
  mockDb.current = db;
});

describe('a helper prompt has no owner-channel rules', () => {
  it('a helper carries none of them, and keeps the inter-agent reply rule', () => {
    const prompt = promptOf('helper');
    for (const mark of OWNER_CHANNEL_MARKS) expect(prompt, mark).not.toContain(mark);
    expect(prompt).toContain('INTER-AGENT REPLY RULE');
    expect(prompt).toContain('`[no-reply]`');
  });

  it('the main agent still carries every one of them', () => {
    const prompt = promptOf('primary');
    for (const mark of OWNER_CHANNEL_MARKS) expect(prompt, mark).toContain(mark);
    expect(prompt).toContain('INTER-AGENT REPLY RULE');
  });
});
