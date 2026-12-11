// An agent's tool guidance names only tools the agent holds: a helper with few tools reads no note about a tool
// it lacks, and an agent that holds a tool still reads that tool's note.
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

vi.mock('../../google/auth.js', () => ({
  getAgentGoogleAccessLevel: () => 'none',
  getGoogleWorkspaceConfig: () => ({ accountEmail: '' }),
  isGoogleConnected: () => false,
  isEmailMonitoringEnabled: () => false,
  isEmailSendingEnabled: () => false,
}));

vi.mock('../../microsoft/auth.js', () => ({
  getAgentMicrosoftAccessLevel: () => 'none',
  getMsAccountType: () => 'msa',
  getMicrosoftWorkspaceConfig: () => ({ accountEmail: '' }),
  isMicrosoftConnected: () => false,
  isMsEmailMonitoringEnabled: () => false,
  isMsEmailSendingEnabled: () => false,
}));

// The one input that moves between cases: the agent's tool surface.
const surface = { tools: [] as ToolDefinition[] };
vi.mock('../../agent/tools/surface.js', () => ({
  getFilteredTools: () => surface.tools,
}));

const tool = (name: string): ToolDefinition => ({
  name,
  description: name,
  input_schema: { type: 'object', properties: {}, required: [] },
});
const hold = (...names: string[]): void => { surface.tools = names.map(tool); };

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, classification TEXT,
      group_id TEXT, parent_agent TEXT, status TEXT, charter TEXT,
      permissions TEXT, spawn_depth INTEGER, created_by TEXT,
      tools_policy TEXT NOT NULL DEFAULT '{}', config TEXT NOT NULL DEFAULT '{}'
    );
  `);
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('bot', 'Bot', 'idle', 'apprentice')").run();
  db.prepare("INSERT INTO agents (id, name, status, classification) VALUES ('primary', 'Primary', 'idle', 'sensei')").run();
  mockDb.current = db;
  surface.tools = [];
});

import { generateToolsGuidance_v2, renderVisibility } from '../assembler.js';

// How each note starts, in the order the section lists them.
const NOTE_STARTS = [
  '- **`web_fetch`** requires a `prompt` parameter',
  '- **`web_browse`** with `extract` action',
  '- **`file_read`** returns up to ~15K tokens',
  '- **A result too long to show whole is kept whole**',
];

describe('a helper reads only about tools it holds', () => {
  it('a helper with only web_search reads no note about a tool it lacks', () => {
    hold('web_search');
    const guidance = generateToolsGuidance_v2('bot');
    for (const name of ['web_fetch', 'web_browse', 'file_read', 'exec', 'recall_recent_thread']) {
      expect(guidance, name).not.toContain(`\`${name}\``);
    }
    expect(guidance).toContain('## How Tools Return Content');
  });

  it('a helper holding web_fetch reads its note and no other tool\'s note', () => {
    hold('web_search', 'web_fetch');
    const guidance = generateToolsGuidance_v2('bot');
    expect(guidance).toContain(NOTE_STARTS[0]);
    expect(guidance).not.toContain('`web_browse`');
  });

  it('an agent holding all four reads all four notes in order, and the search note names no tool', () => {
    hold('web_fetch', 'web_browse', 'file_read', 'tool_result_read');
    const guidance = generateToolsGuidance_v2('primary');
    const at = NOTE_STARTS.map((start) => guidance.indexOf(start));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(guidance).toContain("Use the matching read or get tool when a snippet isn't enough.");
    expect(guidance).not.toContain('`vault_get(entry_id)`');
  });

  it('a helper that cannot create agents is not shown the name of the tool it lacks', () => {
    hold('web_search');
    const guidance = generateToolsGuidance_v2('bot');
    expect(guidance).toContain('You cannot create new agents.');
    expect(guidance).not.toContain('`spawn_agent`');
  });

  it('the visibility law names no delivery tool', () => {
    expect(renderVisibility()).toContain('state it in your reply or deliver the file. The user knows only what you tell them.');
    expect(renderVisibility()).not.toContain('show_to_user');
  });
});