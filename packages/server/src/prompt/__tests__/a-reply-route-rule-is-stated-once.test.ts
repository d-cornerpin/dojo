// Each channel's reply rule has one home, the per-turn [Reply destination] tag: the standing instructions do not
// repeat it, and a helper is not pointed at a bridge state its own turn note does not carry.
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
  getFilteredTools: () => [tool('imessage_send'), tool('send_to_agent'), tool('work_update'), tool('web_search')],
}));

import { assembleSystemFromRegistry, buildAssemblyContext, renderMessageEntry } from '../registry/assembler.js';

const promptOf = (id: string): string => assembleSystemFromRegistry(buildAssemblyContext(id, 'test-model')).text;
const ALSO_CALLS_THE_SEND_TOOL = /do not (also )?(need to )?call `?imessage_send/i;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, classification TEXT, group_id TEXT,
    parent_agent TEXT, status TEXT, charter TEXT, tools_policy TEXT NOT NULL DEFAULT '{}', config TEXT NOT NULL DEFAULT '{}')`);
  db.prepare("INSERT INTO agents (id, name, status, classification, parent_agent) VALUES ('helper', 'Helper', 'idle', 'apprentice', 'primary')").run();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('primary', 'Primary', 'idle', 'sensei')").run();
  mockDb.current = db;
});

describe('a reply route rule is stated once', () => {
  it('the standing instructions of the main agent do not say how an iMessage reply is routed', () => {
    const prompt = promptOf('primary');
    expect(prompt).toContain('## iMessage');
    expect(prompt).not.toMatch(ALSO_CALLS_THE_SEND_TOOL);
  });

  it('the turn note of an iMessage turn says it, once', () => {
    const ctx = { ...buildAssemblyContext('primary', 'test-model'), replyDestination: 'imessage' as const };
    const note = renderMessageEntry('msg.turn-context', ctx);
    const text = typeof note?.content === 'string' ? note.content : '';
    expect(text).toContain('[Reply destination: iMessage to TestUser');
    expect(text.match(/do not also call imessage_send/gi)).toHaveLength(1);
  });

  it('a helper holding imessage_send is told what the tool is for, not that its turn note carries the bridge state', () => {
    const prompt = promptOf('helper');
    expect(prompt).toContain('`imessage_send` sends a text you start yourself');
    expect(prompt).not.toMatch(/Turn context[^\n]*bridge state/);
  });

  it('the message sources leave every reply route to the tag', () => {
    const prompt = promptOf('primary');
    expect(prompt).toContain('tag in the [Turn context] note says how your reply goes.');
    expect(prompt).not.toMatch(/auto-routes? back/i);
  });
});