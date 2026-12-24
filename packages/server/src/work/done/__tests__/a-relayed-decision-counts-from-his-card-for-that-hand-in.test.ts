// An agent relays the owner's decision only from the card that asks about THIS hand-in. A record the ladder wrote with
// no card behind it (he closed it and has written nothing since), and a card raised before the hand-in, ask nothing
// about the newest one; a card he closed and saw come back a day later does not take away the answer he gave it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => ({ ...(await orig<object>()), sendAlert: (await import('./helpers/ladder-world.js')).texts }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runLadder } from '../ladder.js';
import { decide } from '../decide.js';
import { runPMReview } from '../../../tracker/pm-agent.js';
import { dismissOwnerNotice } from '../../../healer/owner-notices.js';
import { freshBoard, handedIn, eventCount, stateOf, ownerSays, relayAnswering, PM, MAIN, WORKER, TASK } from './helpers/decision-world.js';
import { cards, resetLadderWorld, pmCanRun, anchorBack, MIN } from './helpers/ladder-world.js';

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

describe('a relayed decision counts from his card for that hand-in', () => {
  it('a card he closed and has not written since asks nothing about the hand-in', async () => {
    dismissOwnerNotice(`stall:${TASK}`);
    await runLadder(Date.now() + 16 * MIN);
    expect(stallCards()).toHaveLength(0);
    expect(eventCount('validation_escalated')).toBe(1);
    expect((await relayAnswering(yes(), 'Yes, approve it.', 'approve', RELAY)).content).toMatch(/decide only a hand-in the owner was asked about/);
    expect(stateOf()).toBe('handed_in');
  });

  it('a card raised before this hand-in does not answer it', async () => {
    await runLadder(Date.now() + 16 * MIN);
    expect(stallCards()).toHaveLength(1);
    decide({ workId: TASK, deciderAgentId: null, verdict: 'send_back', reason: 'The totals page is missing' });
    expect(stateOf()).toBe('sent_back');
    await handedIn(MAIN);
    const said = yes({ at: 5 * MIN });
    await runPMReview();
    await runPMReview();   // the new hand-in goes to the project manager first
    vi.advanceTimersByTime(DAY);   // the ladder asks the owner once a day, and it asked before the send-back
    await runLadder(Date.now() + MIN);
    expect((await relayAnswering(said, 'Yes, approve it.', 'approve', RELAY)).content).toMatch(/before the owner was asked/);
    expect(stateOf()).toBe('handed_in');
  });

  it('the answer he gave a card stays his answer when the card comes back a day later', async () => {
    await runLadder(Date.now() + 16 * MIN);
    expect(stallCards()).toHaveLength(1);
    const said = yes();
    dismissOwnerNotice(`stall:${TASK}`);
    vi.advanceTimersByTime(DAY);
    ownerSays('ok');                                // he has written since he closed it, so the card comes back
    await runLadder(Date.now() + DAY);
    expect(stallCards()).toHaveLength(2);
    expect((await relayAnswering(said, 'Yes, approve it.', 'approve', RELAY)).isError).toBe(false);
    expect(stateOf()).toBe('done');
  });
});
