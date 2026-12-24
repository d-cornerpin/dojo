// The owner is asked by the card on screen. When an agent relays his decision, the engine reads when he was asked
// from that card, not from the ladder's daily record: a day's second `validation_escalated`, written with no new card,
// does not move the ask later. A message written before the card was raised is still not his answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<object>()), sendAlert: (await import('./helpers/ladder-world.js')).texts }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runLadder } from '../ladder.js';
import { runPMReview } from '../../../tracker/pm-agent.js';
import { stallKey, toldAtMs } from '../../../healer/owner-notices.js';
import { freshBoard, handedIn, eventCount, stateOf, ownerSays, relayAnswering, PM, MAIN, WORKER, TASK } from './helpers/decision-world.js';
import { cards, resetLadderWorld, pmCanRun, anchorBack, MIN } from './helpers/ladder-world.js';
import { doneDb } from './helpers/done-db.js';

const DAY = 24 * 60 * MIN;
/** The main agent's own task, so the owner decides it; an agent that worked none of it relays his words. */
const RELAY = WORKER;
const stallCards = (): typeof cards => cards.filter((c) => c.cardKey === `stall:${TASK}`);
const yes = (over?: Parameters<typeof ownerSays>[1]): string => ownerSays('Yes, approve it.', { agent: RELAY, ...over });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });   // the day a test walks forward is a day of the record too
  resetLadderWorld();
  freshBoard(MAIN); pmCanRun(PM); anchorBack(2 * 60 * MIN);
  await handedIn(MAIN);
  await runPMReview();
  await runPMReview();   // two verdictless reviews: the hand-in is the owner's to decide
});

afterEach(() => { vi.useRealTimers(); });

describe('a relayed decision after a later daily record is accepted', () => {
  it('the day\'s second record does not take away the answer to the card on screen', async () => {
    await runLadder(Date.now() + 16 * MIN);
    expect(stallCards()).toHaveLength(1);
    const toldAt = toldAtMs(stallKey(TASK));
    const said = yes();
    vi.advanceTimersByTime(DAY);
    await runLadder(Date.now() + DAY + MIN);   // a day later: the record is written; the card stands, asked at the same time
    expect(eventCount('validation_escalated')).toBe(2);
    expect(toldAt).not.toBeNull();
    expect(toldAtMs(stallKey(TASK))).toBe(toldAt);
    expect((await relayAnswering(said, 'Yes, approve it.', 'approve', RELAY)).isError).toBe(false);
    expect(stateOf()).toBe('done');
  });

  it('a message written before the card was raised is not his answer', async () => {
    const early = yes({ at: -5 * MIN });
    await runLadder(Date.now() + 16 * MIN);
    expect(stallCards()).toHaveLength(1);
    expect((await relayAnswering(early, 'Yes, approve it.', 'approve', RELAY)).content).toMatch(/before the owner was asked/);
    expect(stateOf()).toBe('handed_in');
  });

  it('a yes with two of his cards open is refused', async () => {
    await runLadder(Date.now() + 16 * MIN);
    doneDb().prepare(
      `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
       VALUES ('task-other', 'task', ?, 'owner', 'tracker', 'task-other', 'handed_in', 'task', 1, 0, 'Book the table', ?, ?)`,
    ).run(WORKER, Date.now(), Date.now());
    doneDb().prepare("INSERT INTO work_events (work_id, kind, actor, payload, created_at) VALUES ('task-other', 'handed_in', ?, '{}', ?)").run(WORKER, Date.now());
    doneDb().prepare("INSERT INTO work_events (work_id, kind, actor, payload, created_at) VALUES ('task-other', 'validation_escalated', 'scheduler', '{}', ?)").run(Date.now());
    expect((await relayAnswering(yes(), 'Yes, approve it.', 'approve', RELAY)).content).toMatch(/two questions to the owner are open/);
    expect(stateOf()).toBe('handed_in');
  });
});
