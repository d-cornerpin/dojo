// A scheduled run that opens another repeating schedule or watch is warned once; the identical repeat goes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { runMigrations } = await import('../../../../../db/migrations.js');
const { runRefusalGates } = await import('../refusal-gates.js');
const { initState } = await import('../../../state.js');
const { NOTHING_RAN } = await import('../../../../engine-lines.js');

const AGENT = 'worker-agent';
const SENTENCE = `${NOTHING_RAN} This turn is a scheduled run, and this call makes another repeating schedule; routines that make routines can multiply. If this run's instructions call for it, repeat the exact same call in this same turn and it will be made.`;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

const gate = (root: { kind: string; id: string }, args: Record<string, unknown>, seen: Set<string>) =>
  runRefusalGates(initState({ agentId: AGENT, turnNumber: 1, lastUserMessageContent: null } as never) as never,
    { id: 'c', name: 'work_open', arguments: args } as never,
    { agentId: AGENT, turnNumber: 1, turnCtx: { root, refusedOnceSigs: seen }, counterparty: null, result: { toolCalls: [] } } as never).refusal;

describe('a scheduled run making a routine is warned once', () => {
  it('in a run, a repeating open is refused once, a watch once, and a one-time open passes', () => {
    const run = { kind: 'occurrence', id: 'run-1' };
    const seen = new Set<string>();
    const repeat = { title: 'Daily digest', repeat_interval: 1, repeat_unit: 'days' };
    const first = gate(run, repeat, seen);
    expect(first?.content.startsWith(NOTHING_RAN)).toBe(true);
    expect(first?.content).toBe(SENTENCE);
    expect(gate(run, repeat, seen)).toBeNull();
    const watch = { title: 'Watch words', watch: { kind: 'words', words: ['x'] } };
    expect(gate(run, watch, seen)?.content).toBe(SENTENCE);
    expect(gate(run, watch, seen)).toBeNull();
    expect(gate(run, { title: 'Once' }, seen)).toBeNull();
  });

  it("a repeating open in the owner's turn passes", () => {
    expect(gate({ kind: 'ask', id: 'm-1' }, { title: 'Daily digest', repeat_interval: 1, repeat_unit: 'days' }, new Set())).toBeNull();
  });
});
