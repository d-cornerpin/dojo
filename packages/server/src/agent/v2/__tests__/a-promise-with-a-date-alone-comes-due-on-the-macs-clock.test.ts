// A promise's `when` is read by the one reader of a time the model gave: a date alone is the start of that day on
// the Mac's clock, and a date that does not exist is refused instead of slid into the next month.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => 'ran') }) }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN } = await import('../../tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('promise-date');
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext } = await import('../../turn-context.js');
const { renderInstant } = await import('../../../memory/message-stamp.js');

const PROMISE = 'call the roofer back';
async function openedWith(when: string): Promise<string> {
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = 1;
  ctx.root = null;
  return text(MAIN, 'work_open', { kind: 'commitment', description: PROMISE, when });
}
const due = (): number | null => (getDb().prepare(
  'SELECT next_attempt_at AS due FROM work WHERE kind = ? AND agent_id = ? AND title = ?')
  .get('commitment', MAIN, PROMISE) as { due: number | null } | undefined)?.due ?? null;

describe('a promise with a date alone', () => {
  beforeEach(() => {
    for (const table of ['work_events', 'work', 'messages', 'deliveries', 'turns']) getDb().prepare(`DELETE FROM ${table}`).run();
    getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', 'on')").run();
  });

  it('comes due at the start of that day on the Mac clock', async () => {
    const start = new Date(2099, 11, 25).getTime();
    const out = await openedWith('2099-12-25');
    expect(due()).toBe(start);
    expect(out).toContain(`comes back to you at ${renderInstant(start)}`);
  });

  it('is refused when the date does not exist, and keeps no time', async () => {
    const out = await openedWith('2099-02-30T10:00');
    expect(out).toContain('could not be read, so this promise has no time');
    expect(due()).toBeNull();
  });
});
