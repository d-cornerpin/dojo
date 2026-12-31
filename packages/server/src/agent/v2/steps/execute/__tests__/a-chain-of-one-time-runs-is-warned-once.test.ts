// A scheduled run that sets up a timed job, whose run sets up another, is warned once in a chain: at its fourth run.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { runMigrations } = await import('../../../../../db/migrations.js');
const { runRefusalGates } = await import('../refusal-gates.js');
const { initState } = await import('../../../state.js');
const { startTurn } = await import('../../../turn-record.js');
const { openTrackerTask } = await import('../../../../../work/tracker-store.js');
const { claimOccurrence } = await import('../../../../../work/occurrences.js');

const AGENT = 'worker-agent';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

/** One timed job opened in turn `from`, fired once: its run and the number of the turn that run started. */
function jobRun(from: number | null): { run: string; turn: number } {
  const job = openTrackerTask({ title: 'Check again', createdBy: AGENT, origin: { kind: 'model', sourceMessageId: null, turn: from, convKey: null } } as never);
  mockDb.current!.prepare("UPDATE work SET schedule_status = 'waiting', is_paused = 0, next_run_at = 1 WHERE id = ?").run(job);
  const run = claimOccurrence({ workId: job, sequence: 1, occurrenceMs: 1, nowMs: Date.now(), nextRunMs: null, agentId: AGENT })!;
  const turn = startTurn({ agentId: AGENT, kind: 'engine', subjectKind: 'engine_event', subjectId: null,
    rootKind: 'occurrence', rootId: run, sourceMessageId: null, convKey: null });
  return { run, turn };
}

const ask = (run: string, args: Record<string, unknown>, seen: Set<string>) =>
  runRefusalGates(initState({ agentId: AGENT, turnNumber: 9, lastUserMessageContent: null } as never) as never,
    { id: 'c', name: 'work_open', arguments: args } as never,
    { agentId: AGENT, turnNumber: 9, turnCtx: { root: { kind: 'occurrence', id: run }, refusedOnceSigs: seen }, counterparty: null, result: { toolCalls: [] } } as never).refusal;

const reminder = { kind: 'reminder', what: 'check again', when: '2030-01-01T09:00' };
const task = { kind: 'task', title: 'Check again', scheduled_start: '2030-01-01T09:00' };

describe('a chain of one-time runs', () => {
  it('is warned at its fourth run, the repeat goes, and the later runs pass', () => {
    let last = jobRun(null);
    for (let link = 1; link <= 2; link++) {
      last = jobRun(last.turn);
      expect(ask(last.run, reminder, new Set())).toBeNull();
    }
    last = jobRun(last.turn);
    const seen = new Set<string>();
    expect(ask(last.run, reminder, seen)?.content).toContain('a chain in which each run set up the next');
    expect(ask(last.run, reminder, seen)).toBeNull();
    expect(ask(last.run, task, seen)?.isError).toBe(true);
    expect(ask(last.run, { kind: 'task', title: 'Write it up' }, seen)).toBeNull();
    for (let link = 4; link <= 6; link++) {
      last = jobRun(last.turn);
      expect(ask(last.run, reminder, new Set())).toBeNull();
    }
  });
});
