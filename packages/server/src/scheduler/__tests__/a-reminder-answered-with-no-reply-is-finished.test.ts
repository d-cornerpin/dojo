// A reminder's wake answered with [no-reply] is closed when its outcome is known: the engine requires the reply
// once, a reminder said then is delivered, one declined twice is undelivered. Neither is work still in progress.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const model = vi.hoisted(() => ({ saysWhenRequired: false }));
const callModel = vi.hoisted(() => vi.fn(async (p: { forceReply?: boolean }) => ({
  content: p.forceReply && model.saysWhenRequired ? 'Time to stretch.' : '[no-reply]', toolCalls: [], inputTokens: 10, outputTokens: 3, stopReason: 'end_turn',
})));
vi.mock('../../agent/model.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), callModel, getContextWindow: () => 200_000,
}));
const box = await import('./helpers/missed-runs-box.js');
const { activeRuns } = await import('../../agent/shared-state.js');
const { closeRunsThatDelivered } = await import('../runner.js');

// The fake clock stays behind the real one, which stamps the delivery rows: a delivery then falls after its run opened.
const T0 = Math.floor(Date.now() / 60_000) * 60_000 - 120 * 60_000;
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

beforeAll(() => {
  box.openBox();
  box.db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'Test', 'anthropic', 'api_key')").run();
  box.db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
    VALUES ('m', 'p', 'Test Model', 'test-1', '["tools"]', 200000, 1)`).run();
  box.db().prepare("UPDATE agents SET model_id = 'm' WHERE id = ?").run(box.MAIN);
});
afterAll(() => box.closeBox());

const one = (sql: string, ...p: unknown[]) => box.db().prepare(sql).get(...p) as Record<string, unknown> | undefined;

async function wakeAndDecline(minute: number, what: string, more: Record<string, unknown>): Promise<string> {
  box.at(at(minute));
  const made = await box.call('work_open', { kind: 'reminder', what, when: at(minute + 5), ...more });
  expect(made.isError, made.content).toBeFalsy();
  const id = /task_id=([\w-]+)/.exec(made.content)![1]!;
  box.at(at(minute + 5.5));
  await box.checkScheduledTasks();
  // The run holds activeRuns until its whole turn has returned.
  await vi.waitFor(() => expect(one("SELECT 1 FROM turns WHERE root_id IN (SELECT id FROM work WHERE parent_id = ?) AND ended_at IS NOT NULL", id)
    && !activeRuns.has(box.MAIN)).toBeTruthy(), { timeout: 10_000 });
  return id;
}

const count = (where: string): number => one(`SELECT COUNT(*) AS n FROM ${where}`)!.n as number;
const hints = () => count("messages WHERE content LIKE '%nothing reached the person%'");
const cards = (id: string) => count(`healer_state WHERE scope = 'owner_told' AND key LIKE '%${id}%'`);

describe('a reminder answered with [no-reply]', () => {
  it.each([
    ['a single one, said when required', 0, {}, true, 'done'],
    ['a repeating one, said when required', 20, { repeat_interval: 1, repeat_unit: 'days' }, true, 'done'],
    ['a single one, declined again', 40, {}, false, 'abandoned'],
    ['a repeating one, declined again', 60, { repeat_interval: 2, repeat_unit: 'days' }, false, 'abandoned'],
  ])('%s', async (name, minute, more, says, state) => {
    model.saysWhenRequired = says;
    const before = hints();
    const id = await wakeAndDecline(minute, `Stretch, ${name}`, more);
    await closeRunsThatDelivered();
    expect(one("SELECT state FROM work WHERE kind = 'occurrence' AND parent_id = ?", id)!.state).toBe(state);
    await vi.waitFor(() => expect(activeRuns.has(box.MAIN)).toBe(false), { timeout: 10_000 });
    expect(hints() - before).toBe(says ? 0 : 1);
    if (says) expect(cards(id)).toBe(0);
    expect(count("messages WHERE content LIKE '%still in progress and assigned to you%'")).toBe(0);
  });
});
