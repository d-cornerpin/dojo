// A reminder whose turn says nothing stays open: no clock closes it. The stalled-work ladder gives its agent
// one hint.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const callModel = vi.hoisted(() => vi.fn(async (_p: { forceReply?: boolean }) => (
  { content: '', toolCalls: [], inputTokens: 10, outputTokens: 0, stopReason: 'end_turn' })));
vi.mock('../../agent/model.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), callModel, getContextWindow: () => 200_000,
}));
const box = await import('./helpers/missed-runs-box.js');
const { cleanupStaleRuns } = await import('../runner.js');
const { runLadder } = await import('../../work/done/ladder.js');
const { activeRuns } = await import('../../agent/shared-state.js');

// The fake clock starts at the real minute: rows SQLite stamps itself carry its own clock, which must not run ahead.
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const cards = (): number => (box.db().prepare(
  "SELECT COUNT(*) AS n FROM healer_state WHERE scope = 'owner_told' AND key LIKE 'routine:%'",
).get() as { n: number }).n;

beforeAll(() => {
  box.openBox();
  box.db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'Test', 'anthropic', 'api_key')").run();
  box.db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m', 'p', 'Test Model', 'test-1', '["tools"]', 200000, 1)`).run();
  box.db().prepare("UPDATE agents SET model_id = 'm' WHERE id = ?").run(box.MAIN);
});
afterAll(() => box.closeBox());

describe('a reminder left unsaid', () => {
  it('gets the required call, stays open through the sweep, and its agent gets one ladder hint', async () => {
    box.at(at(0));
    const made = await box.call('work_open', { kind: 'reminder', what: 'Take the bins out', when: at(5) });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
    box.at(at(5.5));
    await box.checkScheduledTasks();
    const turnEnded = () => box.db().prepare('SELECT 1 FROM turns WHERE ended_at IS NOT NULL').get();
    // The turns row is stamped mid-teardown, but the run holds activeRuns until its finally returns, and the
    // ladder's busy gate reads that release. Wait for the release, not the stamp.
    await vi.waitFor(() => expect(turnEnded() && !activeRuns.has(box.MAIN)).toBeTruthy(), { timeout: 10_000 });
    expect(callModel.mock.calls.at(-1)![0].forceReply).toBe(true);
    expect(cards()).toBe(0);

    box.at(at(40));
    cleanupStaleRuns();
    expect(cards()).toBe(0);
    await runLadder(Date.parse(at(40)));
    expect(box.db().prepare(
      "SELECT COUNT(*) AS n FROM work_events WHERE work_id = ? AND kind = 'audit' AND json_extract(payload, '$.entry_kind') = 'ladder_hint'",
    ).get(id)).toEqual({ n: 1 });
  });
});
