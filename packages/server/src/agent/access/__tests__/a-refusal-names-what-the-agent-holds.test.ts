// A refusal that names the tool groups the agent holds, so one message shows every path closed.
// Covers reading the held groups, the sentence's three shapes, and the real row-17 refusal.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  closeDb: vi.fn(),
}));
// Nothing in this suite needs the runtime, so this mock keeps that module out of the worker.
vi.mock('../../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => { /* no-op */ } }),
}));
// The real logger queues async file writes; the stub keeps those handles out of the worker.
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
  setLogLevel: () => { /* no-op */ },
  setLogBroadcast: () => { /* no-op */ },
  readLogEntries: () => [],
}));
// Reads DOJO_HOME so this mock hands out the worker's private home, never the real one.
vi.mock('../../../home.js', async () => {
  const p = await import('node:path');
  const home = process.env.DOJO_HOME;
  if (!home) throw new Error('DOJO_HOME is unset: vitest.setup.ts gives each worker its own home');
  return {
    homeDir: (): string => home,
    dojoDir: (...segs: string[]): string => p.join(home, '.dojo', ...segs),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { gatesForCall } from '../../tools/gates.js';
import { evaluateGate } from '../../tools/gate-eval.js';
import { forgetAccessGrants } from '../read.js';
import { deriveLegacyGrants } from '../derive.js';
import { heldGroupLabels, heldGroupsClause, HELD_GROUPS_NAMED_MAX } from '../../tools/held-groups.js';
import { TOOL_CATEGORIES } from '../../../tools/categories.js';
import type { AccessGrants } from '@dojo/shared';

const db = (): Database.Database => mockDb.current!;

function agent(id: string, classification: string, mutate?: (g: AccessGrants) => void): void {
  db().prepare(
    `INSERT INTO agents (id, name, status, classification, session_started_at)
     VALUES (?, ?, 'idle', ?, '1970-01-01')`,
  ).run(id, id, classification);
  forgetAccessGrants();
  if (!mutate) return;
  const g = deriveLegacyGrants(id);
  mutate(g);
  db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants: g }), id);
  forgetAccessGrants();
}

const ctx = (agentId: string, name: string, args: Record<string, unknown> = {}) => ({
  agentId, name, args, resolveRef: () => null,
});
const row17 = (name: string, args: Record<string, unknown> = {}) =>
  gatesForCall(name, args).find((g) => g.row === '17');

async function refusalFor(agentId: string, tool: string): Promise<string> {
  const out = await evaluateGate(row17(tool)!, ctx(agentId, tool));
  expect(out.verdict.allowed, `${tool} must be refused for this fixture`).toBe(false);
  return out.verdict.allowed === false ? out.verdict.blockedMessage : '';
}

// beforeEach replaces this handle, so close it here instead of leaking sqlite handles.
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  forgetAccessGrants();
});

// The held groups come from the agent's own grant record, in catalogue order.

describe('§1 which groups does this agent actually hold', () => {
  it('reads the agent\'s own grant record, in declaration order', () => {
    // The grant is written out of order on purpose: the answer's order comes from the catalogue.
    agent('sub', 'ronin', (g) => { g.tools.categories = ['Managing Other Agents', 'Meta']; });
    const held = heldGroupLabels('sub');
    expect(held).not.toBe('*');
    const declarationOrder = TOOL_CATEGORIES.map((c) => c.label)
      .filter((l) => l === 'Meta' || l === 'Managing Other Agents');
    expect(held).toEqual(declarationOrder);
  });

  it('`*` passes through as itself rather than expanding to every label', () => {
    agent('everything', 'ronin', (g) => { g.tools.categories = '*'; });
    expect(heldGroupLabels('everything'), 'thirty-eight labels in a tool result is not an answer')
      .toBe('*');
  });

  it('an agent granted no groups reads as none, not as everything', () => {
    agent('nothing', 'ronin', (g) => { g.tools.categories = []; });
    expect(heldGroupLabels('nothing')).toEqual([]);
  });
});

// The clause tells the agent what to do next, with a shape for each situation.

describe('§2 the sentence tells the agent what to do next', () => {
  it('names the groups it holds, and says to ask by name rather than guess again', () => {
    agent('sub', 'ronin', (g) => { g.tools.categories = ['Meta', 'Managing Other Agents']; });
    const clause = heldGroupsClause('sub');
    expect(clause).toContain('grants cover');
    expect(clause).toContain('Meta');
    expect(clause).toContain('Managing Other Agents');
    expect(clause, 'the whole point is to stop the next blind retry').toContain('ask for the group');
  });

  it('⚠ NO GROUPS is the case report #4 hit, and it says so out loud', () => {
    agent('nothing', 'ronin', (g) => { g.tools.categories = []; });
    const clause = heldGroupsClause('nothing');
    expect(clause).toContain('NO tool groups');
    expect(clause, 'because retrying another tool is exactly what the reporting agent did')
      .toMatch(/cannot work|will not help/);
  });

  it('an all-groups agent is told the refusal is a deny rule, not a missing grant', () => {
    agent('everything', 'ronin', (g) => { g.tools.categories = '*'; });
    const clause = heldGroupsClause('everything');
    expect(clause).toContain('every tool group');
    expect(clause).not.toContain('grants cover');
  });

  it('caps the list so a long grant cannot push the useful half out of the window', () => {
    const many = TOOL_CATEGORIES.map((c) => c.label).slice(0, HELD_GROUPS_NAMED_MAX + 3);
    expect(many.length, 'the catalogue must be big enough to test the cap')
      .toBe(HELD_GROUPS_NAMED_MAX + 3);
    agent('broad', 'ronin', (g) => { g.tools.categories = many; });
    const clause = heldGroupsClause('broad');
    expect(clause).toContain('(+3 more)');
    expect(clause).toContain(many[0]);
    expect(clause, 'past the cap the labels are counted, not printed')
      .not.toContain(many[HELD_GROUPS_NAMED_MAX + 2]);
  });
});

// The real row-17 refusal carries the clause, and a granted call is untouched.

describe('§3 the row-17 refusal carries it', () => {
  beforeEach(() => {
    // A fixture that holds agent groups but no file group, so its write task cannot run.
    agent('file-less', 'ronin', (g) => {
      g.channels.master = true;
      g.tools.categories = ['Meta', 'Managing Other Agents'];
    });
  });

  it('⚠ THE REPORT: the FIRST refusal already says every path is closed', async () => {
    const message = await refusalFor('file-less', 'file_write');

    expect(message).toContain('file_write');
    expect(message).toMatch(/not performed/);
    expect(message).toMatch(/primary agent/);

    expect(message, 'the discovery loop ends here').toContain('grants cover');
    expect(message).toContain('Meta');
    expect(message).toContain('Managing Other Agents');
    expect(message).toContain('ask for the group');
  });

  it('and the second tool the reporting agent reached for says the same thing', async () => {
    const shell = await refusalFor('file-less', 'shell');
    expect(shell).toContain('grants cover');
    expect(shell).toContain('Meta');
  });

  it('a GRANTED call is untouched — the sentence rides refusals only', async () => {
    agent('granted', 'ronin', (g) => { g.tools.categories = '*'; });
    const out = await evaluateGate(row17('file_write')!, ctx('granted', 'file_write'));
    expect(out.verdict.allowed, 'control: this agent holds the group').toBe(true);
  });
});
