// A routine's trigger reaches its agent on the engine lane only: the open chat gets no message for it.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

const sent = vi.hoisted(() => [] as Array<{ type: string }>);
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { type: string }) => { sent.push(e); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
const box = await import('./helpers/missed-runs-box.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

describe('a routine trigger is not a chat message', () => {
  it('a due reminder fires with one run-started event and no chat message', async () => {
    const T0 = Math.floor(Date.now() / 60_000) * 60_000;
    const at = (m: number) => new Date(T0 + m * 60_000).toISOString();
    box.at(at(0));
    const made = await box.call('work_open', { kind: 'reminder', what: 'water the plants', when: at(5) });
    expect(made.isError, made.content).toBeFalsy();
    sent.length = 0;
    box.at(at(5.5));
    await box.checkScheduledTasks();
    expect(box.triggers()).toHaveLength(1);
    expect(sent.filter((e) => e.type === 'task:run_started')).toHaveLength(1);
    expect(sent.filter((e) => e.type === 'chat:message')).toHaveLength(0);
  });
});
