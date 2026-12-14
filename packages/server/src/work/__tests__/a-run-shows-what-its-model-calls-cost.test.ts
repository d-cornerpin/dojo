// A run's history shows the sum of what its own turns' model calls cost, and flags a model with no rate.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-runner';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'run-cost-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const { recordCost } = await import('../../costs/tracker.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { claimOccurrence } = await import('../occurrences.js');
const { listOccurrenceRuns } = await import('../occurrence-runs.js');
const { seedTrackerTask } = await import('./work-fixture.js');

const db = () => connection.getDb();
beforeAll(() => {
  migrations.runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'Runner', 'idle', '{}', 'sensei')").run(AGENT);
  db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('prov', 'Provider', 'openai', 'api_key')").run();
  db().prepare("INSERT INTO models (id, provider_id, name, api_model_id, input_cost_per_m, output_cost_per_m) VALUES ('priced', 'prov', 'Priced', 'priced', 1, 2)").run();
  db().prepare("INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('unpriced', 'prov', 'Unpriced', 'unpriced')").run();
});
afterEach(() => { endTurnContext(AGENT); });
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

let tasks = 0;
/** A schedule with one run whose turn is `turn`; returns the schedule id. */
function scheduleWithRun(turn: number): string {
  const taskId = `sched-${++tasks}`;
  const due = Date.now() - 1000;
  seedTrackerTask(db(), { id: taskId, agentId: AGENT, status: 'on_deck', schedule_status: 'waiting', is_paused: 0, next_run_at: due });
  const runId = claimOccurrence({ workId: taskId, sequence: 1, occurrenceMs: due, nowMs: Date.now(), nextRunMs: null, agentId: AGENT })!;
  db().prepare("INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, answered) VALUES (?, ?, 'engine', 'occurrence', ?, 0)").run(AGENT, turn, runId);
  return taskId;
}
/** One model call billed at `usd`, inside turn `turn` (or outside any turn when undefined). */
function spend(usd: number, turn: number | undefined, modelId = 'priced'): void {
  if (turn !== undefined) openTurnContext(AGENT).turnNumber = turn;
  recordCost({ agentId: AGENT, modelId, providerId: 'prov', inputTokens: 10, outputTokens: 10, costUsd: usd });
  endTurnContext(AGENT);
}
const runOf = (taskId: string) => listOccurrenceRuns(taskId)[0]!;

describe('a run shows what its model calls cost', () => {
  it('sums the cost rows of the run\'s own turn and leaves out other turns and calls outside a turn', () => {
    const taskId = scheduleWithRun(1);
    spend(0.25, 1);
    spend(0.5, 1);
    spend(4, 2);
    spend(8, undefined);
    expect(runOf(taskId).costUsd).toBeCloseTo(0.75);
    expect(runOf(taskId).unpriced).toBe(false);
  });

  it('a run with no cost rows has no cost', () => {
    const taskId = scheduleWithRun(10);
    expect(runOf(taskId).costUsd).toBeNull();
    expect(runOf(taskId).unpriced).toBe(false);
  });

  it('a call on a model with no rate flags the run unpriced', () => {
    const taskId = scheduleWithRun(20);
    spend(0, 20, 'unpriced');
    expect(runOf(taskId)).toMatchObject({ costUsd: 0, unpriced: true });
  });
});
