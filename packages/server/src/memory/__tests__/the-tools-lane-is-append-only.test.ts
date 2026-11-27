// The tools lane is append-only: after any load, or a restart, the earlier tools array
// must be a byte-exact prefix of the later one, so nothing behind the head is rewritten.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  partitionToolsForApiCall,
  markToolsLoaded,
  clearSessionLoadedTools,
  resetRehydrationForTests,
  rehydrateSessionToolsFromHistory,
  DEFAULT_ALWAYS_LOADED_TOOLS,
} from '../../tools/tool-docs.js';
import type { ToolDefinition } from '../../agent/tools/types.js';

const mockDb = { current: null as Database.Database | null };

vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));

const AGENT = 't72b-tools-lane';

function tool(name: string): ToolDefinition {
  return { name, description: `doc for ${name}`, input_schema: { type: 'object', properties: {} } } as ToolDefinition;
}

// `aaa_*` sorts early in the registry and `zzz_*` late, so loads can run against it.
const PERMITTED = [
  'aaa_early_in_registry',
  'mmm_middle_of_registry',
  'load_tool_docs',
  'complete_task',
  'get_current_time',
  'convert_time',
  'channel_inspect',
  // loaded in one batch with another tool and never called: loaded and called differ.
  'nnn_loaded_never_called',
  'zzz_late_in_registry',
].map(tool);

const ALWAYS = DEFAULT_ALWAYS_LOADED_TOOLS;

const names = (p: { tools: ToolDefinition[] }) => p.tools.map((t) => t.name);
const isPrefixOf = (earlier: string[], later: string[]) =>
  earlier.length <= later.length && earlier.every((n, i) => later[i] === n);

describe('T72b/3 — the tools lane is append-only across successive loads', () => {
  beforeEach(() => {
    clearSessionLoadedTools(AGENT);
    resetRehydrationForTests(AGENT);
  });

  it('THE DEFECT: a later load must not move an earlier one', () => {
    markToolsLoaded(AGENT, ['zzz_late_in_registry']);
    const afterFirstLoad = names(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS));

    markToolsLoaded(AGENT, ['aaa_early_in_registry']);
    const afterSecondLoad = names(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS));

    expect(isPrefixOf(afterFirstLoad, afterSecondLoad)).toBe(true);
  });

  it('holds across three loads in descending registry order (the worst case)', () => {
    const snapshots: string[][] = [];
    for (const name of ['zzz_late_in_registry', 'mmm_middle_of_registry', 'aaa_early_in_registry']) {
      markToolsLoaded(AGENT, [name]);
      snapshots.push(names(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS)));
    }
    for (let i = 1; i < snapshots.length; i++) {
      expect(isPrefixOf(snapshots[i - 1], snapshots[i])).toBe(true);
    }
    // the last three, in load order: each load landed at the END of the tail.
    expect(snapshots[2].slice(-3)).toEqual([
      'zzz_late_in_registry', 'mmm_middle_of_registry', 'aaa_early_in_registry',
    ]);
  });

  it('CONTROL — the cached head and its breakpoint never move (S1 preserved)', () => {
    const before = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    markToolsLoaded(AGENT, ['aaa_early_in_registry']);
    const after = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);

    expect(after.cacheBreakpointIndex).toBe(before.cacheBreakpointIndex);
    expect(JSON.stringify(after.tools.slice(0, after.cacheBreakpointIndex + 1)))
      .toBe(JSON.stringify(before.tools.slice(0, before.cacheBreakpointIndex + 1)));
    // the new tool lands behind the breakpoint, never inside the cached head.
    expect(after.tools.findIndex((t) => t.name === 'aaa_early_in_registry'))
      .toBeGreaterThan(after.cacheBreakpointIndex);
  });

  it('CONTROL — determinism survives: same state, byte-identical array', () => {
    markToolsLoaded(AGENT, ['zzz_late_in_registry', 'aaa_early_in_registry']);
    const a = JSON.stringify(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS).tools);
    const b = JSON.stringify(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS).tools);
    expect(a).toBe(b);
  });

  it('CONTROL — a re-load of an already-loaded tool moves nothing', () => {
    markToolsLoaded(AGENT, ['zzz_late_in_registry', 'aaa_early_in_registry']);
    const before = names(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS));
    // load_tool_docs marks every name it hands back, including ones already loaded.
    markToolsLoaded(AGENT, ['zzz_late_in_registry']);
    const after = names(partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS));
    expect(after).toEqual(before);
  });

  it('CONTROL — an always-loaded tool marked by load_tool_docs stays in the head', () => {
    markToolsLoaded(AGENT, ['complete_task']);
    const p = partitionToolsForApiCall(AGENT, PERMITTED, ALWAYS);
    const idx = p.tools.findIndex((t) => t.name === 'complete_task');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThanOrEqual(p.cacheBreakpointIndex);
    expect(p.sessionExtras.map((t) => t.name)).not.toContain('complete_task');
  });
});

// Across a restart, rehydration replays the recorded load calls, so the tail only extends.

const RESTART_AGENT = 't79-across-a-restart';

function seedDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE agents (id TEXT PRIMARY KEY, session_started_at TEXT);
    CREATE TABLE messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT, agent_id TEXT, role TEXT, content TEXT, created_at INTEGER
    );
  `);
  db.prepare('INSERT INTO agents (id, session_started_at) VALUES (?, ?)')
    .run(RESTART_AGENT, null);
  return db;
}

let clock = 1_700_000_000_000;
function say(role: string, content: unknown, agentId = RESTART_AGENT): void {
  clock += 1000;
  mockDb.current!.prepare(
    'INSERT INTO messages (id, agent_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(`m${clock}`, agentId, role, typeof content === 'string' ? content : JSON.stringify(content), clock);
}

// The assistant `tool_use` record the load sequence is read back from.
const loadCall = (...tools: string[]) => [
  { type: 'tool_use', id: `call_${tools.join('_')}`, name: 'load_tool_docs', input: { tools } },
];
// Calling a tool is a different set, in a different order, from loading it.
const toolCall = (name: string) => [{ type: 'tool_use', id: `call_${name}_run`, name, input: {} }];

// A simulated restart: the in-memory load set and its rehydrated flag are both gone.
function restart(agentId: string): void {
  clearSessionLoadedTools(agentId); // drops the set (and marks the agent rehydrated)
  resetRehydrationForTests(agentId); // and a restart clears that flag too
}

describe('T79 — the load sequence survives the process boundary', () => {
  beforeEach(() => {
    mockDb.current = seedDb();
    clearSessionLoadedTools(RESTART_AGENT);
    resetRehydrationForTests(RESTART_AGENT);
  });
  afterEach(() => {
    mockDb.current?.close();
    mockDb.current = null;
  });

  it('THE DEFECT: three loads, then a restart — the array must still extend, not reshuffle', () => {
    // Three sequential load calls; the middle batch carries a tool never called.
    say('assistant', loadCall('zzz_late_in_registry'));
    markToolsLoaded(RESTART_AGENT, ['zzz_late_in_registry']);
    say('assistant', toolCall('zzz_late_in_registry'));

    say('assistant', loadCall('mmm_middle_of_registry', 'nnn_loaded_never_called'));
    markToolsLoaded(RESTART_AGENT, ['mmm_middle_of_registry', 'nnn_loaded_never_called']);

    say('assistant', loadCall('aaa_early_in_registry'));
    markToolsLoaded(RESTART_AGENT, ['aaa_early_in_registry']);
    // Called in the opposite order to the load order, so call order cannot pass for it.
    say('assistant', toolCall('aaa_early_in_registry'));
    say('assistant', toolCall('mmm_middle_of_registry'));

    const before = names(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS));
    expect(before.slice(-4)).toEqual([
      'zzz_late_in_registry', 'mmm_middle_of_registry', 'nnn_loaded_never_called', 'aaa_early_in_registry',
    ]);

    restart(RESTART_AGENT);
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    const after = names(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS));

    expect(isPrefixOf(before, after)).toBe(true);
    expect(after).toEqual(before);
  });

  it('a tool that was loaded and never called is not forgotten', () => {
    say('assistant', loadCall('aaa_early_in_registry', 'nnn_loaded_never_called'));
    markToolsLoaded(RESTART_AGENT, ['aaa_early_in_registry', 'nnn_loaded_never_called']);
    say('assistant', toolCall('aaa_early_in_registry'));

    restart(RESTART_AGENT);
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    const p = partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS);
    expect(p.sessionExtras.map((t) => t.name)).toEqual([
      'aaa_early_in_registry', 'nnn_loaded_never_called',
    ]);
  });

  it('the batch keeps the order the model asked for it in, not the order it got used in', () => {
    say('assistant', loadCall('zzz_late_in_registry', 'aaa_early_in_registry'));
    markToolsLoaded(RESTART_AGENT, ['zzz_late_in_registry', 'aaa_early_in_registry']);
    say('assistant', toolCall('aaa_early_in_registry'));
    say('assistant', toolCall('zzz_late_in_registry'));

    restart(RESTART_AGENT);
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    expect(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS).sessionExtras.map((t) => t.name))
      .toEqual(['zzz_late_in_registry', 'aaa_early_in_registry']);
  });

  it('requirement preserved (#15) — a tool it was USING with no load on record still comes back, at the END', () => {
    // A used tool with no load on record returns behind everything the record names.
    say('assistant', loadCall('zzz_late_in_registry'));
    say('assistant', toolCall('aaa_early_in_registry'));

    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    expect(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS).sessionExtras.map((t) => t.name))
      .toEqual(['zzz_late_in_registry', 'aaa_early_in_registry']);
  });

  it('CONTROL — a pre-reset load is not re-imported after a restart', () => {
    // The session boundary keeps a cleared session dropped across the restart.
    say('assistant', loadCall('zzz_late_in_registry'));
    const boundary = new Date(clock + 1000).toISOString().replace('T', ' ').slice(0, 19);
    mockDb.current!.prepare('UPDATE agents SET session_started_at = ? WHERE id = ?')
      .run(boundary, RESTART_AGENT);
    clock += 2000;
    say('assistant', loadCall('aaa_early_in_registry'));

    restart(RESTART_AGENT);
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    expect(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS).sessionExtras.map((t) => t.name))
      .toEqual(['aaa_early_in_registry']);
  });

  it('CONTROL — rehydration still runs at most once per agent per process', () => {
    say('assistant', loadCall('zzz_late_in_registry'));
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    // A second call must be a no-op even if the history grew underneath it.
    say('assistant', loadCall('aaa_early_in_registry'));
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    expect(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS).sessionExtras.map((t) => t.name))
      .toEqual(['zzz_late_in_registry']);
  });

  it('CONTROL — a re-load after a restart still moves nothing', () => {
    say('assistant', loadCall('zzz_late_in_registry'));
    markToolsLoaded(RESTART_AGENT, ['zzz_late_in_registry']);
    say('assistant', loadCall('mmm_middle_of_registry'));
    markToolsLoaded(RESTART_AGENT, ['mmm_middle_of_registry']);
    const before = names(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS));

    restart(RESTART_AGENT);
    rehydrateSessionToolsFromHistory(RESTART_AGENT);
    // The model re-asks for one it already has, and then asks for a new one.
    markToolsLoaded(RESTART_AGENT, ['zzz_late_in_registry']);
    markToolsLoaded(RESTART_AGENT, ['aaa_early_in_registry']);
    const after = names(partitionToolsForApiCall(RESTART_AGENT, PERMITTED, ALWAYS));

    expect(isPrefixOf(before, after)).toBe(true);
    expect(after.slice(-1)).toEqual(['aaa_early_in_registry']);
  });
});
