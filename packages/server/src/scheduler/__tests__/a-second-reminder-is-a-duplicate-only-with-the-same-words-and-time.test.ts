// A second reminder with the same words at another time opens. The same words at the same time are refused,
// and the override the refusal names is one the reminder itself takes.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => { box.openBox(); box.at('2026-03-02T08:00:00Z'); });
afterAll(() => box.closeBox());

const remind = (what: string, when: string, more: Record<string, unknown> = {}) =>
  box.call('work_open', { kind: 'reminder', what, when, ...more });
const daily = { repeat_interval: 1, repeat_unit: 'days' };

/** Refused as a duplicate, and the same call with the offered override opens. */
async function refusedUntilOverridden(what: string, when: string, more: Record<string, unknown> = {}): Promise<void> {
  const again = await remind(what, when, more);
  expect(again.content).toContain('allow_duplicate=true');
  expect(again.content).not.toContain('task_id=');
  expect(again.content).not.toContain('status="cancelled"');
  const anyway = await remind(what, when, { ...more, allow_duplicate: true });
  expect(anyway.content).toContain('task_id=');
}

describe('a second reminder', () => {
  it('opens once', async () => {
    expect((await remind('Ask about the permit', '2026-03-02T09:00')).content).toContain('task_id=');
    expect((await remind('Ask about the permit', '2026-03-02T09:30')).content).toContain('task_id=');
    await refusedUntilOverridden('Ask about the permit', '2026-03-02T09:00');
  });

  it('repeating, is matched on its words and its time too', async () => {
    expect((await remind('Water the plants', '2026-03-02T10:00', daily)).content).toContain('task_id=');
    expect((await remind('Walk the dog', '2026-03-02T11:00', daily)).content).toContain('task_id=');
    expect((await remind('Water the plants', '2026-03-02T18:00', daily)).content).toContain('task_id=');
    box.at('2026-03-02T08:30:00Z'); // past the five-minute guard: the standing schedule is what refuses
    await refusedUntilOverridden('Water the plants', '2026-03-02T10:00', daily);
  });

  it('repeating, is the same reminder whatever its first date, on the clock of its zone', async () => {
    const la = { ...daily, local_timezone: 'America/Los_Angeles' };
    const weekly = { repeat_interval: 1, repeat_unit: 'weeks' };
    expect((await remind('Stand up', '2026-03-03T09:00', la)).content).toContain('task_id=');
    expect((await remind('Call home', '2026-03-03T12:00', weekly)).content).toContain('task_id=');
    expect((await remind('Call home', '2026-03-04T12:00', weekly)).content).toContain('task_id=');
    expect((await remind('Sip water', '2026-03-02T09:00', { repeat_interval: 30, repeat_unit: 'minutes' })).content).toContain('task_id=');
    await refusedUntilOverridden('Stand up', '2026-03-10T09:00', la); // past the daylight saving change
    await refusedUntilOverridden('Call home', '2026-03-10T12:00', weekly);
    box.at('2026-03-02T08:45:00Z');
    await refusedUntilOverridden('Sip water', '2026-03-02T11:10', { repeat_interval: 30, repeat_unit: 'minutes' });
  });
});
