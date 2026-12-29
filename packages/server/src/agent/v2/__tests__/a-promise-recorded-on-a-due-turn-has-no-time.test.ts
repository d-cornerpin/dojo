// The turn a promise's due time started is the last place a new time should arm the clock: a model that
// re-promises each time it wakes would bring itself back 1,440 times a day. The promise is still recorded, its
// time is dropped, and the answer names the promise that woke the agent so it knows why it is back.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const wake = vi.hoisted(() => vi.fn(async (_agentId: string, _content: string) => 'ran'));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN } = await import('../../tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('due-turn');
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');

/** The one promise every case opens on an ordinary turn; its due time is what starts the due turn. */
const PROMISE = 'Check the shoot permit';
/** The promise a weak model records again in each due turn. */
const RE_PROMISE = 'Check the permit for the shoot';
/** A second promise the due turn records, for the case that tries two. */
const SECOND = 'Check the weather for the shoot';

/** A time as the tool reads it: the Mac's own clock, no zone. */
function local(ms: number): string {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const sql = (statement: string, ...args: unknown[]): void => { getDb().prepare(statement).run(...args); };

const idOf = (title: string): string => (getDb().prepare(
  "SELECT id FROM work WHERE kind = 'commitment' AND agent_id = ? AND title = ?")
  .get(MAIN, title) as { id: string } | undefined)?.id ?? '';

const timedRows = (): number => (getDb().prepare(
  'SELECT COUNT(*) AS n FROM work WHERE next_attempt_at IS NOT NULL').get() as { n: number }).n;

/**
 * The scripted wake: the oldest unserved event row is taken as this turn's trigger, the turn opens with it, the
 * script runs through the tool, and the promise the wake came for has its time cleared, as the turn's finalize
 * (promiseTurnFinished) does.
 */
let start = Math.ceil(Date.now() / 60_000) * 60_000;
let turnNumber = 0;
let wakes = 0;
let answers: string[] = [];
let script: () => Array<[string, Record<string, unknown>]> = () => [];

/**
 * An ordinary turn: no trigger message, so the tool sees nothing that started it.
 */
async function ordinaryTurn(calls: Array<[string, Record<string, unknown>]>): Promise<string[]> {
  const out: string[] = [];
  turnNumber += 1;
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = turnNumber;
  ctx.root = null;
  for (const [name, args] of calls) out.push(await text(MAIN, name, args));
  endTurnContext(MAIN);
  return out;
}

beforeEach(() => {
  start += 3 * 86_400_000;
  vi.useFakeTimers({ now: start });
  for (const table of ['work_events', 'work', 'messages', 'deliveries', 'turns']) getDb().prepare(`DELETE FROM ${table}`).run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', 'on')").run();
  turnNumber = 0;
  wakes = 0;
  answers = [];
  script = () => [];
  wake.mockReset();
  wake.mockImplementation(async (id: string) => {
    wakes += 1;
    const trigger = getDb().prepare(
      "SELECT id, task_id FROM messages WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL ORDER BY seq LIMIT 1",
    ).get(id) as { id: string; task_id: string | null } | undefined;
    if (!trigger) return 'ran';
    turnNumber += 1;
    sql('UPDATE messages SET served_by_turn = ? WHERE id = ?', turnNumber, trigger.id);
    const ctx = openTurnContext(id);
    ctx.turnNumber = turnNumber;
    ctx.root = null;
    ctx.triggerMessageId = trigger.id;
    for (const [name, args] of script()) answers.push(await text(id, name, args));
    if (trigger.task_id) sql('UPDATE work SET next_attempt_at = NULL, updated_at = ? WHERE id = ?', Date.now(), trigger.task_id);
    endTurnContext(id);
    return 'ran';
  });
});

afterEach(() => {
  endTurnContext(MAIN);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('a promise recorded on a due turn', () => {
  it('sets no wake-up: one wake the whole day, and the answer names the promise that started the turn', async () => {
    script = () => [
      ['work_open', { kind: 'commitment', description: RE_PROMISE, when: local(Date.now() + 60_000) }],
      ['get_current_time', {}],
    ];
    await ordinaryTurn([['work_open', { kind: 'commitment', description: PROMISE, when: local(Date.now() + 60_000) }]]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(wakes).toBe(1);
    expect(answers).toHaveLength(2);
    expect(answers[0]).toMatch(/^\[OK]/);
    expect(answers[0]).toContain(
      `It has no time: this turn was started by your promise "${PROMISE}" (id ${idOf(PROMISE)}) coming due, `
      + 'and a promise brings you back by itself once, so one recorded in this turn sets no wake-up.',
    );
    expect(answers[1]).not.toMatch(/^Error/);
    expect(timedRows()).toBe(0);
    expect(idOf(RE_PROMISE)).not.toBe('');
  });

  it('with no time given, it is told to deliver now, never to give a time', async () => {
    script = () => [['work_open', { kind: 'commitment', description: RE_PROMISE }]];
    await ordinaryTurn([['work_open', { kind: 'commitment', description: PROMISE, when: local(Date.now() + 60_000) }]]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(wakes).toBe(1);
    expect(answers[0]).toMatch(/It has no time, so nothing brings you back to it: deliver it in this turn\.$/);
  });

  it('two promises a minute ahead in each due turn: still one wake, and no row carries a time', async () => {
    script = () => [
      ['work_open', { kind: 'commitment', description: RE_PROMISE, when: local(Date.now() + 60_000) }],
      ['work_open', { kind: 'commitment', description: SECOND, when: local(Date.now() + 60_000) }],
    ];
    await ordinaryTurn([['work_open', { kind: 'commitment', description: PROMISE, when: local(Date.now() + 60_000) }]]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(wakes).toBe(1);
    expect(timedRows()).toBe(0);
    expect(idOf(RE_PROMISE)).not.toBe('');
    expect(idOf(SECOND)).not.toBe('');
  });

  it('a promise made on an ordinary turn still books its wake (guard)', async () => {
    script = () => [['work_open', { kind: 'commitment', description: RE_PROMISE, when: local(Date.now() + 60_000) }]];
    await ordinaryTurn([['work_open', { kind: 'commitment', description: PROMISE, when: local(Date.now() + 60_000) }]]);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(wakes).toBe(1);
    const [again] = await ordinaryTurn([
      ['work_open', { kind: 'commitment', description: 'Meet the crew at the lot', when: local(Date.now() + 60_000) }],
    ]);
    expect(again).toContain('It comes back to you at');
    await vi.advanceTimersByTimeAsync(22 * 3_600_000);
    expect(wakes).toBe(2);
    expect(timedRows()).toBe(0);
  });

  it('a time already past in the due turn gets the same answer, and no wake follows', async () => {
    script = () => [['work_open', { kind: 'commitment', description: RE_PROMISE, when: local(Date.now() - 60_000) }]];
    await ordinaryTurn([['work_open', { kind: 'commitment', description: PROMISE, when: local(Date.now() + 60_000) }]]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(wakes).toBe(1);
    expect(answers[0]).toContain(`It has no time: this turn was started by your promise "${PROMISE}"`);
    expect(timedRows()).toBe(0);
  });
});
